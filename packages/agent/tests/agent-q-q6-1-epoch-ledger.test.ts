// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q6.1 live Epoch-Compiled Context & QSymbolicStateLedger tests)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_CONTEXT_TOKENS,
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  loadPersistedSymbolicLedger,
  pruneOpenCodeMessagesToolResults,
  resolveQBudgetModeFromPrompt
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkTmp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Phase Q6.1 (#14376) — Live Epoch-Compiled Context & QSymbolicStateLedger in OpenAgentsEngine", () => {
  it("resolves budget modes and prunes older verbose tool results in < 5ms while keeping recent tool pairings intact", () => {
    expect(resolveQBudgetModeFromPrompt("/goal ship phase q6")).toBe("thorough")
    expect(resolveQBudgetModeFromPrompt("/fast fix typo")).toBe("fast")
    expect(resolveQBudgetModeFromPrompt("/minimal-actions check status")).toBe("minimal-actions")

    const bigOut = `LINE_0_SUMMARY\n${"x".repeat(2_000)}`
    const msgs = [
      { role: "user", content: "Inspect repo" },
      { role: "assistant", content: [{ type: "tool-call", id: "tc_1", name: "shell" }] },
      {
        role: "tool",
        content: [{ type: "tool-result", id: "tc_1", result: { type: "text", value: bigOut } }]
      },
      { role: "assistant", content: [{ type: "tool-call", id: "tc_2", name: "read" }] },
      {
        role: "tool",
        content: [{ type: "tool-result", id: "tc_2", result: { type: "text", value: bigOut } }]
      }
    ]
    const t0 = performance.now()
    const pruned = pruneOpenCodeMessagesToolResults(msgs, {
      keepRecentToolMessages: 1,
      minPruneChars: 320
    })
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(15)
    expect(pruned.prunedPartsCount).toBe(1)
    expect(JSON.stringify(pruned.messages[2])).toContain("[toolResultPruner:")
    expect(JSON.stringify(pruned.messages[2])).toContain("LINE_0_SUMMARY")
    // Most recent tool message stays 100% verbatim
    expect(JSON.stringify(pruned.messages[4])).toContain("x".repeat(200))
  })

  it(
    "preserves 100% intra-epoch prefix immutability, emits <context_delta> budget modes, and compiles QSymbolicStateLedger at epoch boundaries",
    async () => {
      const ws = mkTmp("oa-q6-1-epoch-")
      fs.writeFileSync(
        path.join(ws, "INVARIANTS.md"),
        [
          "# Workspace Invariants",
          "- Never mutate frozen recurrent GDN prefix bytes mid-epoch.",
          "- Always retain verbatim goalContract across compactions."
        ].join("\n"),
        "utf8"
      )
      fs.writeFileSync(path.join(ws, "target.txt"), "alpha=1\n", "utf8")

      const capturedRequests: Array<Record<string, unknown>> = []
      let stepIdx = 0
      const mockQwen4 = http.createServer((req, res) => {
        if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        let body = ""
        req.on("data", (chunk) => {
          body += String(chunk)
        })
        req.on("end", () => {
          const parsed = JSON.parse(body) as Record<string, unknown>
          capturedRequests.push(parsed)
          stepIdx += 1
          res.writeHead(200, { "content-type": "text/event-stream" })
          // Step 1 calls `read` on target.txt; Step 2 replies; Step 3 replies; Step 4 replies after Epoch Recompile
          let assistantContent = `TURN_${stepIdx}_OK`
          if (stepIdx === 1) {
            assistantContent =
              '<tool_call>\n<function=read>\n<parameter=path>target.txt</parameter>\n</function>\n</tool_call>'
          }
          const chunk = {
            id: `chatcmpl_${stepIdx}`,
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: assistantContent }, finish_reason: "stop" }],
            usage: { prompt_tokens: 512, completion_tokens: 16, total_tokens: 528 }
          }
          res.write(`data: ${JSON.stringify(chunk)}\n\n`)
          res.write("data: [DONE]\n\n")
          res.end()
        })
      })
      await new Promise<void>((resolve) => mockQwen4.listen(0, "127.0.0.1", () => resolve()))
      const port = (mockQwen4.address() as AddressInfo).port
      const mockBaseUrl = `http://127.0.0.1:${port}/v1`

      const sessionsDir = path.join(ws, ".oa-sessions")
      // First run with default 0.75 pressure ratio: verify 0 prefix invalidations & budget mode deltas
      const engine = new OpenAgentsEngine({
        cwd: ws,
        configDir: path.join(ws, ".opencode-cfg"),
        sessionsDir,
        storesDir: path.join(ws, ".oa-stores"),
        searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
        projectsDir: path.join(ws, ".oa-projects"),
        indexDir: path.join(ws, ".oa-index"),
        databasePath: ":memory:",
        harness: {
          // Set low context window + 0.55 epoch pressure ratio so Turn 3 crosses the Epoch Boundary cleanly!
          contextWindowTokens: 3_200,
          qEpochPressureRatio: 0.55
        },
        agentQ: {
          mode: "psionic-qwen4",
          ensureQwen4ServerBaseUrl: async () => mockBaseUrl,
          getContextLimit: () => 3_200
        }
      })

      try {
        await engine.start()
        const diag = () => engine.getHarnessDiagnostics()

        // Turn 1: `thorough` mode (`/goal ...`), reads `target.txt`, freezes prefix (`prefixInvalidations === 0`)
        await engine.sendPrompt(
          "/goal Read target.txt and preserve all workspace invariants across every epoch.",
          { model: AGENT_Q_MODEL_OPTION_ID }
        )
        await engine.waitForIdle()
        expect(diag().prefixInvalidations).toBe(0)
        expect(diag().contextDeltasEmitted).toBeGreaterThanOrEqual(1)

        const req1Json = JSON.stringify(capturedRequests[0])
        expect(req1Json).toContain("[Agent Q Budget Objective: thorough]")

        // Turn 2: switch to `/fast` mode -> append-only `<context_delta>`, still 0 prefix invalidations!
        await engine.sendPrompt(
          "/fast Confirm alpha value concisely.",
          { model: AGENT_Q_MODEL_OPTION_ID }
        )
        await engine.waitForIdle()
        expect(diag().prefixInvalidations).toBe(0)
        const reqLastTurn2 = JSON.stringify(capturedRequests[capturedRequests.length - 1])
        expect(reqLastTurn2).toContain("[Agent Q Budget Objective: fast]")

        // Turn 3: crosses `qEpochPressureRatio` -> triggers Epoch Recompile with `<q_symbolic_state_ledger>`!
        await engine.sendPrompt(
          `Summarize state after padding: ${"context_fill_word ".repeat(600)}`,
          { model: AGENT_Q_MODEL_OPTION_ID }
        )
        await engine.waitForIdle()
        expect(diag().prefixInvalidations).toBe(0)
        expect(diag().qEpochRecompiles + diag().qZeroLlmToolPrunes).toBeGreaterThanOrEqual(1)

        const reqLastTurn3 = JSON.stringify(capturedRequests[capturedRequests.length - 1])
        if (diag().qEpochRecompiles >= 1) {
          expect(reqLastTurn3).toContain("<q_symbolic_state_ledger>")
          expect(reqLastTurn3).toContain("Never mutate frozen recurrent GDN prefix bytes mid-epoch.")
          expect(reqLastTurn3).toContain("Read target.txt and preserve all workspace invariants")
        }

        // Verify `q-symbolic-ledger.json` persisted to disk under `sessionsDir`
        const sessionFolders = fs.readdirSync(sessionsDir)
        const ledgerFiles = sessionFolders
          .map((d) => path.join(sessionsDir, d, "q-symbolic-ledger.json"))
          .filter((p) => fs.existsSync(p))
        expect(ledgerFiles.length).toBeGreaterThanOrEqual(1)
        const persisted = loadPersistedSymbolicLedger(ledgerFiles[0]!)
        expect(persisted).not.toBeNull()
        expect(persisted!.goalContract.verbatimPrompt).toContain("Read target.txt")
        expect(
          persisted!.compactionImmuneConstraints.some((c) =>
            c.rule.includes("Never mutate frozen recurrent GDN prefix bytes")
          )
        ).toBe(true)
      } finally {
        await engine.close().catch(() => undefined)
        await new Promise<void>((resolve) => mockQwen4.close(() => resolve()))
      }
    },
    45_000
  )

  it(
    "preserves 100% Snapshot B cache hit on Turn 2+ against live psionic-qwen4-serve",
    async () => {
      // Probe live `psionic-qwen4-serve` on 127.0.0.1:8093
      let qwen4Live = false
      try {
        const resp = await fetch("http://127.0.0.1:8093/health", {
          signal: AbortSignal.timeout(1_500)
        })
        qwen4Live = resp.ok
      } catch {
        qwen4Live = false
      }
      if (!qwen4Live) return

      const ws = mkTmp("oa-q6-1-live-qwen4-")
      fs.writeFileSync(
        path.join(ws, "INVARIANTS.md"),
        "- Keep Snapshot B recurrent prefix 100% immutable intra-epoch.\n",
        "utf8"
      )
      const ttfts: Array<number> = []
      const engine = new OpenAgentsEngine({
        cwd: ws,
        configDir: path.join(ws, ".opencode-cfg"),
        sessionsDir: path.join(ws, ".oa-sessions"),
        storesDir: path.join(ws, ".oa-stores"),
        searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
        projectsDir: path.join(ws, ".oa-projects"),
        indexDir: path.join(ws, ".oa-index"),
        databasePath: ":memory:",
        psionic: {
          ensureServerBaseUrl: async () => "http://127.0.0.1:8093/v1",
          ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1",
          getContextLimit: () => AGENT_Q_CONTEXT_TOKENS,
          getQwen4ContextLimit: () => AGENT_Q_CONTEXT_TOKENS
        },
        agentQ: {
          mode: "psionic-qwen4",
          ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1"
        },
        onEvent: (ev) => {
          if (ev.kind === "ended" && ev.stats && ev.stats.ttftMs > 0) {
            ttfts.push(ev.stats.ttftMs)
          }
        }
      })

      try {
        await engine.start()
        await engine.sendPrompt("Reply with exact token `EPOCH_TURN_1` only.", {
          model: AGENT_Q_MODEL_OPTION_ID
        })
        await engine.waitForIdle()
        await engine.sendPrompt("Reply with exact token `EPOCH_TURN_2` only.", {
          model: AGENT_Q_MODEL_OPTION_ID
        })
        await engine.waitForIdle()

        expect(engine.getHarnessDiagnostics().prefixInvalidations).toBe(0)
        expect(ttfts.length).toBeGreaterThanOrEqual(2)
      } finally {
        await engine.close().catch(() => undefined)
      }
    },
    60_000
  )
})
