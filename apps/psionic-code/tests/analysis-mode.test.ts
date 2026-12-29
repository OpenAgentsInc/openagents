import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  ANALYSIS_MODEL_CARBON,
  ANALYSIS_MODEL_NEON,
  analyzeSessionTurn,
  computeGeminiGaListCostUsd,
  DaemonAnalysisService,
  normalizeAnalysisModelId,
  redactAnalysisText,
  type AnalysisConfigV1,
  type AnalysisCritiqueV1
} from "../src/server/analysisMode.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"

const DEFAULT_CFG: AnalysisConfigV1 = {
  enabled: true,
  model: ANALYSIS_MODEL_NEON,
  autoOnAnomaly: true
}

describe("Analysis Mode — Layer 1 deterministic auditor", () => {
  it("scores a clean turn as ok (100/100) with zero findings", () => {
    const rep = analyzeSessionTurn(
      {
        sessionId: "ses_clean",
        turnNumber: 1,
        prompt: "Summarize the build script.",
        assistantText: "The build script compiles Coax kernels and bundles the macOS Metal app.",
        model: "psionic/zeratul",
        ttftMs: 420,
        totalMs: 2_300,
        rounds: 2,
        roundUsages: [
          { round: 1, inputTokens: 1200, cachedInputTokens: 0, outputTokens: 120, cacheHitPct: 0 },
          { round: 2, inputTokens: 1400, cachedInputTokens: 1260, outputTokens: 140, cacheHitPct: 90 }
        ],
        toolCalls: [
          {
            name: "read",
            rawArgs: '{"path":"apps/psionic-desktop/build.sh"}',
            ok: true,
            preview: "#!/usr/bin/env bash",
            durationMs: 12
          }
        ],
        zeratulTraces: [{ actionZone: "read_only", s1LatencyMs: 38 }]
      },
      DEFAULT_CFG
    )
    expect(rep.severity).toBe("ok")
    expect(rep.score).toBe(100)
    expect(rep.findings).toHaveLength(0)
    expect(rep.metrics.cacheHitPct).toBe(90)
    expect(rep.metrics.actionZone).toBe("read_only")
    expect(rep.contract.passedAllGates).toBe(true)
    expect(rep.contract.gatesPassed).toBe(6)
    expect(rep.contract.ceilingScore).toBeGreaterThanOrEqual(96)
    expect(rep.bucket).toBeUndefined()
  })

  it("detects slow TTFT, low KV cache hit, duplicate tool calls, consecutive tool errors, and prose-leaked tool markup", () => {
    const rep = analyzeSessionTurn(
      {
        sessionId: "ses_bad",
        turnNumber: 3,
        prompt: "Fix the bug in app.ts",
        assistantText: "Sure, running now:\n**Tool Call: bash**\n<invoke name=\"bash\">ls</invoke>",
        model: "psionic/zeratul",
        ttftMs: 22_500,
        totalMs: 68_000,
        rounds: 3,
        midTurnCompacts: 1,
        roundUsages: [
          { round: 1, inputTokens: 4000, cachedInputTokens: 0, outputTokens: 80, cacheHitPct: 0 },
          { round: 2, inputTokens: 4200, cachedInputTokens: 630, outputTokens: 80, cacheHitPct: 15 },
          { round: 3, inputTokens: 4400, cachedInputTokens: 440, outputTokens: 80, cacheHitPct: 10 }
        ],
        toolCalls: [
          { name: "read", rawArgs: '{"path":"a.ts"}', ok: false, preview: "Error: ENOENT", durationMs: 20 },
          { name: "read", rawArgs: '{"path":"a.ts"}', ok: false, preview: "Unknown tool or schema validation failed", durationMs: 25 }
        ],
        s2Escalations: 2,
        gaCostUsd: 0.31
      },
      DEFAULT_CFG
    )

    expect(rep.severity).toBe("critical")
    expect(rep.score).toBeLessThan(50)
    const codes = new Set(rep.findings.map((f) => f.code))
    expect(codes.has("slow_ttft")).toBe(true)
    expect(codes.has("slow_turn")).toBe(true)
    expect(codes.has("low_kv_cache")).toBe(true)
    expect(codes.has("mid_turn_compact")).toBe(true)
    expect(codes.has("duplicate_tool_call")).toBe(true)
    expect(codes.has("consecutive_tool_errors")).toBe(true)
    expect(codes.has("tool_schema_error")).toBe(true)
    expect(codes.has("prose_tool_leak")).toBe(true)
    expect(codes.has("s2_escalation_churn")).toBe(true)
    expect(codes.has("high_cost")).toBe(true)
    expect(rep.contract.passedAllGates).toBe(false)
    expect(rep.contract.failedGates).toContain("G2_FAST_S1_AND_TOOLS")
    expect(rep.contract.failedGates).toContain("G3_ZERO_SPIN_AND_GARBAGE")
    expect(rep.bucket).toBe("harness_bug")
  })

  it("hydrates turn telemetry from session JSONL transcript when live fields are omitted", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-analysis-jsonl-"))
    const jsonlPath = path.join(tmpDir, "ses_hist.jsonl")
    const lines = [
      JSON.stringify({ type: "session_start", model: "psionic/zeratul", provider: "psionic-local" }),
      JSON.stringify({ type: "user_prompt", turn: 2, prompt: "Check cache" }),
      JSON.stringify({
        type: "round_usage",
        turn: 2,
        round: 1,
        inputTokens: 2000,
        cachedInputTokens: 0,
        outputTokens: 60,
        cacheHitPct: 0
      }),
      JSON.stringify({
        type: "round_usage",
        turn: 2,
        round: 2,
        inputTokens: 2200,
        cachedInputTokens: 660,
        outputTokens: 60,
        cacheHitPct: 30
      }),
      JSON.stringify({
        type: "zeratul_trace",
        turn: 2,
        frame: { actionZone: "edit_patch", lockedTool: "edit", s1LatencyMs: 42 }
      }),
      JSON.stringify({
        type: "assistant_turn",
        turn: 2,
        text: "Done.",
        rounds: 2,
        metrics: { firstTokenMs: 9500, durationMs: 12000 }
      })
    ]
    fs.writeFileSync(jsonlPath, `${lines.join("\n")}\n`, "utf8")
    try {
      const rep = analyzeSessionTurn(
        {
          sessionId: "ses_hist",
          turnNumber: 0,
          prompt: "",
          assistantText: "",
          transcriptPath: jsonlPath
        },
        DEFAULT_CFG
      )
      expect(rep.turnNumber).toBe(2)
      expect(rep.metrics.ttftMs).toBe(9500)
      expect(rep.metrics.cacheHitPct).toBe(30)
      expect(rep.metrics.actionZone).toBe("edit_patch")
      expect(rep.metrics.lockedTool).toBe("edit")
      expect(rep.severity).toBe("warn")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Analysis Mode — GA list pricing, model normalization & secret redaction", () => {
  it("prices Neon and Carbon strictly at published Google GA On-Demand list rates", () => {
    // Neon: $3.00 in / $0.15 cached / $15.00 out per 1M
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_NEON, 1_000_000, 0, 0)).toBe(3)
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_NEON, 1_000_000, 1_000_000, 0)).toBe(0.15)
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_NEON, 0, 0, 1_000_000)).toBe(15)
    // Carbon: $4.00 in / $0.20 cached / $20.00 out per 1M
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_CARBON, 1_000_000, 0, 0)).toBe(4)
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_CARBON, 1_000_000, 1_000_000, 0)).toBe(0.2)
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_CARBON, 0, 0, 1_000_000)).toBe(20)
    // Mixed cached + uncached + output
    expect(computeGeminiGaListCostUsd(ANALYSIS_MODEL_NEON, 200_000, 100_000, 10_000)).toBeCloseTo(
      0.3 + 0.015 + 0.15,
      6
    )
    expect(normalizeAnalysisModelId("carbon")).toBe(ANALYSIS_MODEL_CARBON)
    expect(normalizeAnalysisModelId("neon")).toBe(ANALYSIS_MODEL_NEON)
  })

  it("strictly redacts tokens, API keys, JWTs, and private keys before deep critique or issue filing", () => {
    const raw = [
      "Authorization: Bearer super_secret_token_9876543210",
      "OA key: oa_live_secret_1234567890abcdef",
      "GH: ghp_abcdefghijklmnopqrstuvwxyz123456",
      "Google: AIzaSyD1234567890abcdefGHIJKLMNO",
      "JWT: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDU2In0.signature1234567890",
      "OPENAI_API_KEY=sk-proj-secret1234567890abcdef",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
    ].join("\n")
    const scrubbed = redactAnalysisText(raw)
    expect(scrubbed).not.toContain("super_secret_token_9876543210")
    expect(scrubbed).not.toContain("oa_live_secret_1234567890abcdef")
    expect(scrubbed).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz123456")
    expect(scrubbed).not.toContain("AIzaSyD1234567890abcdefGHIJKLMNO")
    expect(scrubbed).not.toContain("signature1234567890")
    expect(scrubbed).not.toContain("sk-proj-secret1234567890abcdef")
    expect(scrubbed).not.toContain("MIIEowIBAAKCAQEA")
  })
})

describe("Analysis Mode — Hybrid cadence, loop prevention & daemon HTTP routes", () => {
  it("auto-triggers critique ONLY on enabled anomaly turns, skips ok turns and fix sessions", async () => {
    const called: Array<{ sessionId: string; model: string }> = []
    const published: Array<Record<string, unknown>> = []
    const service = new DaemonAnalysisService({
      getEventFeed: () =>
        ({
          publishSync: (ev: Record<string, unknown>) => {
            published.push(ev)
          }
        }) as never,
      critiqueFn: (opts) =>
        Effect.sync((): AnalysisCritiqueV1 => {
          called.push({ sessionId: opts.snapshot.sessionId, model: opts.model })
          return {
            summary: "Fixed KV cache miss caused by unstable tool prompt.",
            rootCause: "Dynamic timestamp injected into system prefix.",
            bucket: "harness_bug",
            hardNegativeActionTuple: null,
            suspectedFiles: ["apps/psionic-code/src/chat/session.ts"],
            fixPrompt: "Remove dynamic timestamp from system prefix.",
            issueTitle: "[Analysis] KV cache miss on multi-round turn",
            issueBody: "Root cause: dynamic timestamp in system prefix.",
            gaCostUsd: 0.0042,
            generatedAt: new Date().toISOString()
          }
        })
    })

    // 1. Disabled by default -> no auto-critique even on anomaly
    await Effect.runPromise(
      service.onTurnCompletedEffect({
        sessionId: "ses_1",
        turnNumber: 1,
        prompt: "hi",
        assistantText: "",
        ttftMs: 25_000,
        totalMs: 26_000
      })
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(called).toHaveLength(0)

    // 2. Enable Analysis Mode + switch to Carbon
    service.updateConfig("ses_1", { enabled: true, model: "carbon", autoOnAnomaly: true })

    // 3. Clean turn -> no auto-critique
    await Effect.runPromise(
      service.onTurnCompletedEffect({
        sessionId: "ses_1",
        turnNumber: 2,
        prompt: "say ok",
        assistantText: "ok",
        ttftMs: 120,
        totalMs: 200
      })
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(called).toHaveLength(0)

    // 4. Anomaly turn -> auto-triggers Carbon critique!
    await Effect.runPromise(
      service.onTurnCompletedEffect({
        sessionId: "ses_1",
        turnNumber: 3,
        prompt: "fix build",
        assistantText: "**Tool Call: bash**",
        ttftMs: 300,
        totalMs: 500
      })
    )
    await new Promise((r) => setTimeout(r, 40))
    expect(called).toEqual([{ sessionId: "ses_1", model: ANALYSIS_MODEL_CARBON }])
    expect(service.getReport("ses_1").critiqueStatus).toBe("ready")
    expect(published.some((e) => e["type"] === "analysis.updated")).toBe(true)

    // 5. Fix session NEVER auto-triggers critique (loop prevention)
    service.markFixSession("ses_fix_99")
    await Effect.runPromise(
      service.onTurnCompletedEffect({
        sessionId: "ses_fix_99",
        turnNumber: 1,
        prompt: "fix anomaly",
        assistantText: "",
        ttftMs: 25_000,
        totalMs: 26_000
      })
    )
    await new Promise((r) => setTimeout(r, 25))
    expect(called).toHaveLength(1)
  })

  it("serves GET /analysis, POST /config, /run, /fix-session, and /file-issue over loopback daemon HTTP", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-analysis-srv-"))
    const filedIssues: Array<{ repo: string; title: string; body: string }> = []
    const analysisService = new DaemonAnalysisService({
      critiqueFn: (opts) =>
        Effect.succeed({
          summary: `Critiqued with ${opts.model}`,
          rootCause: "Repeated identical bash call failed due to missing cwd.",
          bucket: "zct1_cartridge" as const,
          hardNegativeActionTuple: {
            stateQuery: "Round 0 read-only repo inspection",
            wrongAction: "bash",
            goldenAction: "read"
          },
          suspectedFiles: ["apps/psionic-code/src/server/analysisMode.ts"],
          fixPrompt: "Verify cwd before invoking bash tool.",
          issueTitle: "[Analysis] Duplicate bash tool failures",
          issueBody: "Detected repeated identical bash tool failures.",
          gaCostUsd: 0.0031,
          generatedAt: new Date().toISOString()
        })
    })
    const server = new PsionicDaemonServer({
      daemonDir: tmpDir,
      port: 0,
      writeServiceFile: false,
      persistSession: false,
      enableMemoryGuard: false,
      defaultCwd: tmpDir,
      analysisService,
      createGitHubIssueEffect: (input) =>
        Effect.sync(() => {
          filedIssues.push(input)
          return {
            issueNumber: 15999,
            issueUrl: `https://github.com/${input.repo}/issues/15999`
          }
        })
    })

    try {
      const reg = await server.start()
      const headers = {
        authorization: `Bearer ${reg.token}`,
        "content-type": "application/json"
      }

      // Seed an anomaly with an embedded secret in prompt to test redaction on issue filing
      await Effect.runPromise(
        analysisService.onTurnCompletedEffect({
          sessionId: "ses_live_1",
          turnNumber: 1,
          prompt: "Debug auth with token oa_secret_should_never_leak_999999",
          assistantText: "**Tool Call: read**",
          ttftMs: 12_000,
          totalMs: 14_000
        })
      )

      // GET /api/sessions/ses_live_1/analysis
      const getRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis`, { headers })
      expect(getRes.status).toBe(200)
      const rep0 = (await getRes.json()) as { severity: string; turnNumber: number; config: { model: string } }
      expect(rep0.severity).toBe("critical")
      expect(rep0.turnNumber).toBe(1)
      expect(rep0.config.model).toBe(ANALYSIS_MODEL_NEON)

      // POST /api/sessions/ses_live_1/analysis/config -> toggle enabled + Carbon
      const cfgRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/config`, {
        method: "POST",
        headers,
        body: JSON.stringify({ enabled: true, model: ANALYSIS_MODEL_CARBON })
      })
      expect(cfgRes.status).toBe(200)
      const repCfg = (await cfgRes.json()) as { config: { enabled: boolean; model: string } }
      expect(repCfg.config.enabled).toBe(true)
      expect(repCfg.config.model).toBe(ANALYSIS_MODEL_CARBON)

      // POST /api/sessions/ses_live_1/analysis/run -> deep critique
      const runRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/run`, {
        method: "POST",
        headers,
        body: JSON.stringify({})
      })
      expect(runRes.status).toBe(200)
      const repRun = (await runRes.json()) as {
        critiqueStatus: string
        critiqueModel: string
        critique?: { summary: string; suspectedFiles: Array<string> }
      }
      expect(repRun.critiqueStatus).toBe("ready")
      expect(repRun.critiqueModel).toBe(ANALYSIS_MODEL_CARBON)
      expect(repRun.critique?.summary).toContain(ANALYSIS_MODEL_CARBON)

      // POST /api/sessions/ses_live_1/analysis/fix-session -> creates new bypassPermissions session
      const fixRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/fix-session`, {
        method: "POST",
        headers,
        body: JSON.stringify({})
      })
      expect(fixRes.status).toBe(200)
      const fixBody = (await fixRes.json()) as { ok: boolean; sessionId: string; fixPrompt: string }
      expect(fixBody.ok).toBe(true)
      expect(fixBody.sessionId.length).toBeGreaterThan(3)
      expect(analysisService.isFixSession(fixBody.sessionId)).toBe(true)
      expect(fixBody.fixPrompt).not.toContain("oa_secret_should_never_leak_999999")

      // POST /api/sessions/ses_live_1/analysis/file-issue -> creates redacted GitHub issue
      const issueRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/file-issue`, {
        method: "POST",
        headers,
        body: JSON.stringify({})
      })
      expect(issueRes.status).toBe(200)
      const issueBody = (await issueRes.json()) as {
        ok: boolean
        issueNumber: number
        issueUrl: string
      }
      expect(issueBody.ok).toBe(true)
      expect(issueBody.issueNumber).toBe(15999)
      expect(issueBody.issueUrl).toBe("https://github.com/OpenAgentsInc/openagents/issues/15999")
      expect(filedIssues).toHaveLength(1)
      expect(filedIssues[0]!.body).not.toContain("oa_secret_should_never_leak_999999")
      expect(filedIssues[0]!.body).toContain("[REDACTED_OA_KEY]")

      // POST /api/sessions/ses_live_1/analysis/pin-golden -> appends redacted GoldenTraceEntryV1
      const pinRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/pin-golden`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          expectedFiles: ["apps/psionic-code/src/server/analysisMode.ts"],
          requiredSubstrings: ["analyzeSessionTurn"]
        })
      })
      expect(pinRes.status).toBe(200)
      const pinBody = (await pinRes.json()) as {
        ok: boolean
        entryId: string
        path: string
        entry: { schema: string; prompt: string; baselineContract: { gatesPassed: number; score: number } }
        report: { lastGoldenEntryId?: string; contract: { gatesPassed: number; ceilingScore: number } }
      }
      expect(pinBody.ok).toBe(true)
      expect(pinBody.entryId.startsWith("gt_")).toBe(true)
      expect(pinBody.entry.schema).toBe("zeratul.golden_trace.v1")
      expect(pinBody.entry.prompt).not.toContain("oa_secret_should_never_leak_999999")
      expect(pinBody.entry.prompt).toContain("[REDACTED_OA_KEY]")
      expect(pinBody.report.lastGoldenEntryId).toBe(pinBody.entryId)
      const goldenRaw = fs.readFileSync(pinBody.path, "utf8")
      expect(goldenRaw).toContain(pinBody.entryId)
      expect(goldenRaw).not.toContain("oa_secret_should_never_leak_999999")

      // POST /api/sessions/ses_live_1/analysis/mark-fucked -> triggers 4-bucket critique & appends FuckedRunReceiptV1
      const fuckedRes = await fetch(`${reg.url}/api/sessions/ses_live_1/analysis/mark-fucked`, {
        method: "POST",
        headers,
        body: JSON.stringify({ note: "Leaked tool prose with key oa_secret_should_never_leak_999999" })
      })
      expect(fuckedRes.status).toBe(200)
      const fuckedBody = (await fuckedRes.json()) as {
        ok: boolean
        receiptId: string
        path: string
        receipt: {
          schema: string
          bucket: string
          failedGates: Array<string>
          hardNegativeActionTuple: { stateQuery: string; wrongAction: string; goldenAction: string } | null
        }
        report: { lastFuckedReceiptId?: string; bucket?: string }
      }
      expect(fuckedBody.ok).toBe(true)
      expect(fuckedBody.receiptId.startsWith("fr_")).toBe(true)
      expect(fuckedBody.receipt.schema).toBe("zeratul.fucked_run.v1")
      expect(fuckedBody.receipt.bucket).toBe("zct1_cartridge")
      expect(fuckedBody.receipt.failedGates).toContain("G3_ZERO_SPIN_AND_GARBAGE")
      expect(fuckedBody.receipt.hardNegativeActionTuple).toEqual({
        stateQuery: "Round 0 read-only repo inspection",
        wrongAction: "bash",
        goldenAction: "read"
      })
      expect(fuckedBody.report.lastFuckedReceiptId).toBe(fuckedBody.receiptId)
      expect(fuckedBody.report.bucket).toBe("zct1_cartridge")
      const fuckedRaw = fs.readFileSync(fuckedBody.path, "utf8")
      expect(fuckedRaw).toContain(fuckedBody.receiptId)
      expect(fuckedRaw).not.toContain("oa_secret_should_never_leak_999999")
    } finally {
      await server.stop()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
