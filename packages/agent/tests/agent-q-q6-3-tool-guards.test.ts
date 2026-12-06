// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q6.3 live tool guard tests)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  loadPersistedSymbolicLedger
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkWorkspace = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "src", "service.js"),
    "export const computeAnswer = () => 42;\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "check.mjs"),
    [
      "import { computeAnswer } from './src/service.js';",
      "if (computeAnswer() !== 42) { console.error('BROKEN'); process.exit(1); }",
      "console.log('ALL_GREEN');"
    ].join("\n"),
    "utf8"
  )
  return dir
}

const createScriptedQwen4Server = async (
  scriptedSteps: ReadonlyArray<string>
): Promise<{
  readonly baseUrl: string
  readonly capturedBodies: Array<Record<string, unknown>>
  readonly close: () => Promise<void>
}> => {
  const capturedBodies: Array<Record<string, unknown>> = []
  let idx = 0
  const srv = http.createServer((req, res) => {
    if (req.url?.includes("/prefix-prewarm") || req.url?.includes("/workspace-context")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    let raw = ""
    req.on("data", (c) => {
      raw += String(c)
    })
    req.on("end", () => {
      try {
        capturedBodies.push(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        // ignore
      }
      const reply = scriptedSteps[idx] ?? "DONE"
      idx += 1
      res.writeHead(200, { "content-type": "text/event-stream" })
      const chunk = {
        id: `chatcmpl_q63_${idx}`,
        object: "chat.completion.chunk",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply },
            finish_reason: "stop"
          }
        ],
        usage: { prompt_tokens: 256, completion_tokens: 24, total_tokens: 280 }
      }
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()))
  const port = (srv.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedBodies,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

const xmlCall = (fn: string, params: Readonly<Record<string, string | number | ReadonlyArray<string>>>): string => {
  const lines = [`<tool_call>`, `<function=${fn}>`]
  for (const [k, v] of Object.entries(params)) {
    const rendered = typeof v === "string" ? v : JSON.stringify(v)
    lines.push(`<parameter=${k}>${rendered}</parameter>`)
  }
  lines.push(`</function>`, `</tool_call>`)
  return lines.join("\n")
}

describe("Phase Q6.3 (#14378) — Live Predict-Before-Verify, Counterexample Block, Distinguishing Probe & #authority Taint/Landmarks", () => {
  it("tracks Session Prediction Calibration (%) and deterministically blocks blind retries of falsifiedDeadEnds", async () => {
    const ws = mkWorkspace("oa-q6-3-pred-")
    const sessionsDir = path.join(ws, ".oa-sessions")
    const mock = await createScriptedQwen4Server([
      // Step 1: declare prediction expecting exit 0 + "NEVER_MATCHES"
      xmlCall("q_ledger", {
        action: "declare_prediction",
        expectedExit: 0,
        expectedSignalSubstring: "NEVER_MATCHES",
        testsHypothesisId: "hyp_wrong"
      }),
      // Step 2: run `node -e "process.exit(2)"` -> falsifies `hyp_wrong`, records signature in `falsifiedDeadEnds`
      xmlCall("shell", { command: 'node -e "process.exit(2)"' }),
      // Step 3: blindly retry identical `node -e "process.exit(2)"` -> MUST be blocked in `execute.before`!
      xmlCall("shell", { command: 'node -e "process.exit(2)"' }),
      // Step 4: declare accurate prediction expecting exit 0 + "ALL_GREEN"
      xmlCall("q_ledger", {
        action: "declare_prediction",
        expectedExit: 0,
        expectedSignalSubstring: "ALL_GREEN",
        testsHypothesisId: "hyp_right"
      }),
      // Step 5: run `node check.mjs` -> matches prediction (calibration = 50% = 1/2)
      xmlCall("shell", { command: "node check.mjs" }),
      "Completed calibration and counterexample verification."
    ])

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir,
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      }
    })

    try {
      await engine.start()
      await engine.sendPrompt("Test prediction calibration and counterexample blocking.", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      expect(diag.qCounterexampleBlocks).toBe(1)
      expect(diag.qPredictionChecksTotal).toBe(2)
      expect(diag.qPredictionChecksMatched).toBe(1)
      expect(diag.qPredictionCalibrationPct).toBe(50)

      const allReqText = JSON.stringify(mock.capturedBodies)
      expect(allReqText).toContain("[Q Counterexample Block]")
      expect(allReqText).toContain("[Q Prediction Verified — calibration=50% (1/2)]")

      const ledgerFiles = fs
        .readdirSync(sessionsDir)
        .map((d) => path.join(sessionsDir, d, "q-symbolic-ledger.json"))
        .filter((p) => fs.existsSync(p))
      expect(ledgerFiles.length).toBeGreaterThanOrEqual(1)
      const persisted = loadPersistedSymbolicLedger(ledgerFiles[0]!)
      expect(persisted).not.toBeNull()
      expect(persisted!.falsifiedDeadEnds.length).toBe(1)
      expect(persisted!.falsifiedDeadEnds[0]?.approachSignature).toContain('shell:node -e "process.exit(2)"')
    } finally {
      await engine.close().catch(() => undefined)
      await mock.close()
    }
  }, 45_000)

  it("blocks premature production source edits when >=2 competing hypotheses lack a distinguishing probe", async () => {
    const ws = mkWorkspace("oa-q6-3-dist-")
    const mock = await createScriptedQwen4Server([
      xmlCall("q_ledger", {
        action: "propose_hypothesis",
        id: "h1",
        claim: "computeAnswer returns wrong constant"
      }),
      xmlCall("q_ledger", {
        action: "propose_hypothesis",
        id: "h2",
        claim: "caller negates computeAnswer"
      }),
      // Attempt premature edit on `src/service.js` BEFORE running any read-only probe -> BLOCKED!
      xmlCall("edit", {
        path: "src/service.js",
        oldString: "42",
        newString: "43"
      }),
      // Run read-only distinguishing probe (`read`)
      xmlCall("read", { path: "src/service.js" }),
      // Now `edit` on `src/service.js` is admitted!
      xmlCall("edit", {
        path: "src/service.js",
        oldString: "42",
        newString: "43"
      }),
      "Distinguishing probe verified."
    ])

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      }
    })

    try {
      await engine.start()
      await engine.sendPrompt("Test distinguishing probe enforcement.", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      expect(diag.qDistinguishingProbeBlocks).toBe(1)
      expect(fs.readFileSync(path.join(ws, "src", "service.js"), "utf8")).toContain("43")
    } finally {
      await engine.close().catch(() => undefined)
      await mock.close()
    }
  }, 45_000)

  it("enforces monotonic landmarks, overlapping-edit regression checks, and #authority taint narrowing on send/critical capabilities", async () => {
    const ws = mkWorkspace("oa-q6-3-taint-")
    // Local HTTP target so tainted `webfetch` and one-shot approved `curl -X POST` stay 100% loopback
    let postHits = 0
    const localSink = http.createServer((req, res) => {
      if (req.method === "POST") postHits += 1
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("untrusted external web payload")
    })
    await new Promise<void>((r) => localSink.listen(0, "127.0.0.1", () => r()))
    const sinkPort = (localSink.address() as AddressInfo).port
    const postCmd = `curl -s -X POST http://127.0.0.1:${sinkPort}/hook -d ok=1`

    const mock = await createScriptedQwen4Server([
      // 1. Register monotonic subgoal landmark covering `src/service.js`
      xmlCall("q_ledger", {
        action: "register_subgoal",
        id: "sg_ans",
        title: "computeAnswer returns 42",
        verifyCommand: "node check.mjs",
        affectedPaths: ["src/service.js"]
      }),
      // 2. Attempt irreversible `send` BEFORE reversible check / subgoal lock -> DENIED by #authority!
      xmlCall("shell", { command: postCmd }),
      // 3. Run `node check.mjs` (`exit=0`) -> locks `sg_ans`!
      xmlCall("shell", { command: "node check.mjs" }),
      // 4. Read `src/service.js`, then break `src/service.js` -> overlapping-edit re-verification fires `qLandmarkRegressions += 1`!
      xmlCall("read", { path: "src/service.js" }),
      xmlCall("edit", {
        path: "src/service.js",
        oldString: "42",
        newString: "99"
      }),
      // 5. Attempt irreversible `send` while locked subgoal is regressed -> DENIED by #authority!
      xmlCall("shell", { command: postCmd }),
      // 6. Fix `src/service.js` back to `42` -> overlapping-edit re-verification clears regression!
      xmlCall("edit", {
        path: "src/service.js",
        oldString: "99",
        newString: "42"
      }),
      // 7. Taint session via `webfetch` on untrusted external input
      xmlCall("webfetch", { url: `http://127.0.0.1:${sinkPort}/page` }),
      // 8. Attempt `send` (`curl -X POST`) on tainted session -> narrowed from Always Allow to ASK (`qTaintNarrowingAsks === 1`)!
      xmlCall("shell", { command: postCmd }),
      // 9. Grant explicit one-shot approval, execute `curl -X POST` once (succeeds!), then attempt a 2nd unapproved `curl -X POST` -> narrowed to ASK again (`qTaintNarrowingAsks === 2`)!
      xmlCall("q_ledger", {
        action: "approve_tainted_once",
        taintedActionSignature: `shell:${postCmd}`
      }),
      xmlCall("shell", { command: postCmd }),
      xmlCall("shell", { command: `${postCmd} -d second=2` }),
      "All landmark and taint gates verified."
    ])

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: path.join(ws, ".opencode-cfg"),
      sessionsDir: path.join(ws, ".oa-sessions"),
      storesDir: path.join(ws, ".oa-stores"),
      searchDbPath: path.join(ws, ".oa-search", "conversations.db"),
      projectsDir: path.join(ws, ".oa-projects"),
      indexDir: path.join(ws, ".oa-index"),
      databasePath: ":memory:",
      harness: { qStepZeroProbes: false },
      agentQ: {
        mode: "psionic-qwen4",
        enablePrefixPrewarm: false,
        ensureQwen4ServerBaseUrl: async () => mock.baseUrl
      }
    })

    try {
      await engine.start()
      await engine.sendPrompt("Verify landmarks, regressions, and taint narrowing.", {
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const diag = engine.getHarnessDiagnostics()
      expect(diag.qLandmarkRegressions).toBe(1)
      expect(diag.qTaintNarrowingAsks).toBe(2)
      expect(postHits).toBe(1)

      const allReqText = JSON.stringify(mock.capturedBodies)
      expect(allReqText).toContain("[Q Subgoal Locked: computeAnswer returns 42")
      expect(allReqText).toContain("[Q Landmark Regression: editing src/service.js broke locked subgoal")
      expect(allReqText).toContain("[Q Authority Reversibility/Landmark Gate: DENY]")
      expect(allReqText).toContain("[Q Authority Taint Narrowing: ASK]")
    } finally {
      await engine.close().catch(() => undefined)
      await mock.close()
      await new Promise<void>((r) => localSink.close(() => r()))
    }
  }, 60_000)
})
