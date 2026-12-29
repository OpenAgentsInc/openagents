import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { parseCliArgs } from "../src/cliArgs.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { GoalStore } from "../src/chat/goalMode.ts"
import { BUILTIN_SLASH_COMMANDS } from "../src/tui/autocomplete.ts"
import { handleClientSlashInput } from "../src/tui/clientSessionSlash.ts"
import {
  fetchDaemonDayToDayConfig,
  formatAnalysisSummaryText,
  normalizeAnalysisReportPayload,
  updateDaemonDayToDayConfig
} from "../src/tui/daemonZeratulClient.ts"
import { AnalysisModalController } from "../src/tui/modals/analysisModal.ts"
import {
  buildHudFooterSnapshot,
  buildStatusLineSnapshot
} from "../src/tui/statusLine.ts"
import { resolveThemePreset } from "../src/tui/theme.ts"
import {
  buildZeratulDoctorCheck,
  formatZeratulAgentStatusReport,
  probeZeratulThreeTierStack
} from "../src/tui/zeratulDiagnostics.ts"
import {
  DEFAULT_ZERATUL_HUD_STATE,
  formatZeratulHudBadge,
  parseZeratulSystemOneNotice
} from "../src/tui/zeratulHud.ts"

describe("Zeratul TUI HUD & SystemOneNotice parsing (#15171)", () => {
  it("formats zone1, zone2, and zone3 action_gate notices in z1 style", () => {
    const z1 = parseZeratulSystemOneNotice(
      "zeratul:action_gate",
      "zone=zone1 tools=0 src=cartridge pAns=0.942 margin=0.610",
      4
    )
    expect(z1.handled).toBe(true)
    expect(z1.streamLine).toContain("zone1 FORCE_ANSWER")
    expect(z1.streamLine).toContain("p=0.94")
    expect(z1.streamLine).toContain("Δ=0.61")

    const z2 = parseZeratulSystemOneNotice(
      "zeratul:action_gate",
      "zone=zone2 tool=read tools=1 src=cartridge pTop=0.912 margin=0.840 pathEnum=1",
      3
    )
    expect(z2.handled).toBe(true)
    expect(z2.streamLine).toContain("zone2 LOCK read")

    const z3 = parseZeratulSystemOneNotice(
      "zeratul:action_gate",
      "zone=zone3 tools=3 [read,grep,bash] src=cartridge pTop=0.520 margin=0.140",
      5
    )
    expect(z3.handled).toBe(true)
    expect(z3.streamLine).toContain("zone3 ABSTAIN [read,grep,bash]")

    const z3Pruned = parseZeratulSystemOneNotice(
      "zeratul:action_gate",
      "zone=zone3_pruned_menu tools=4 src=cartridge pAns=0.015 pTop=0.455 margin=0.352",
      11
    )
    expect(z3Pruned.handled).toBe(true)
    expect(z3Pruned.streamLine).toBe("S1 gate · zone3 ABSTAIN [4 tools] (p=0.46, Δ=0.35) (11ms)")
  })

  it("handles zeratul:prefetch, zeratul:compact, zeratul:verify, zeratul:escalate, and zeratul:escalate_done", () => {
    const pre = parseZeratulSystemOneNotice("zeratul:prefetch", "evidence.v3.7 3 files", 18)
    expect(pre.handled).toBe(true)
    expect(pre.streamLine).toBe("S1 prefetch · evidence.v3.7 3 files (18ms)")

    const cmp = parseZeratulSystemOneNotice("zeratul:compact", "5,275B → 85B", 142)
    expect(cmp.handled).toBe(true)
    expect(cmp.streamLine).toBe("Dragoon-Compact · 5,275B → 85B (142ms)")

    const ver = parseZeratulSystemOneNotice("zeratul:verify", "ALLOW_STOP", 15, false)
    expect(ver.handled).toBe(true)
    expect(ver.streamLine).toBe("S1 verify · ALLOW_STOP (15ms)")

    const esc = parseZeratulSystemOneNotice(
      "zeratul:escalate",
      "proactive_daytoday_neon -> google/gemini-4-neon (high): architecture synthesis",
      12
    )
    expect(esc.handled).toBe(true)
    expect(esc.hudPatch?.backend).toBe("S2 Neon")
    expect(esc.hudPatch?.s2Active).toBe(true)
    expect(esc.streamLine).toContain("↑ S2 Neon")

    const done = parseZeratulSystemOneNotice(
      "zeratul:escalate_done",
      "ok=true model=google/gemini-4-neon usd=0.140000 session_usd=0.140000 cap_usd=5.00 profile=balanced band=OK cached_tok=12000 cache_hit_pct=82.5% duration_ms=11200",
      11200
    )
    expect(done.handled).toBe(true)
    expect(done.hudPatch?.backend).toBe("S2 Neon")
    expect(done.hudPatch?.s2Active).toBe(false)
    expect(done.hudPatch?.sessionGaCostUsd).toBeCloseTo(0.14, 5)
    expect(done.hudPatch?.profile).toBe("balanced")
    expect(done.hudPatch?.budgetBand).toBe("OK")
    expect(done.streamLine).toContain("$0.14 GA")
    expect(done.streamLine).toContain("cache 83%")
  })

  it("formats live Zeratul HUD badges and statusLine snapshots", () => {
    expect(formatZeratulHudBadge(DEFAULT_ZERATUL_HUD_STATE)).toBe("S1 $0.00 · Balanced")
    expect(
      formatZeratulHudBadge({
        ...DEFAULT_ZERATUL_HUD_STATE,
        backend: "S2 Carbon",
        sessionGaCostUsd: 0.42,
        profile: "max-speed",
        budgetBand: "WARN",
        analysisEnabled: true,
        analysisScore: 94,
        analysisGatesPassed: 6,
        analysisGatesTotal: 6
      })
    ).toBe("S2 Carbon $0.42 · Max-Speed [WARN] · J=94 (6/6)")

    const theme = resolveThemePreset("dark").tokens
    const hud = buildHudFooterSnapshot({
      endpoint: {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul",
        executionStrategy: "zeratul-crafted"
      },
      mode: "local",
      permissionMode: "bypassPermissions",
      zeratulBadge: "S1 $0.00 · Balanced",
      rightText: "ctrl+c ×2 exit",
      columns: 120,
      theme
    })
    expect(hud.leftPlain).toContain("Zeratul")
    expect(hud.leftPlain).toContain("S1 $0.00 · Balanced")

    const sl = buildStatusLineSnapshot({
      modelId: "psionic/zeratul",
      cwd: "/tmp/repo",
      usedTokens: 1200,
      totalTokens: 65536,
      permissionMode: "bypassPermissions",
      zeratul: {
        backend: "S2 Neon",
        profile: "balanced",
        gaCostUsd: 0.14,
        budgetBand: "OK"
      }
    })
    expect(sl.zeratul).toEqual({
      backend: "S2 Neon",
      profile: "balanced",
      ga_cost_usd: 0.14,
      budget_band: "OK"
    })
  })
})

describe("Live 3-tier Zeratul diagnostics (/agent status & /doctor)", () => {
  it("probes :8093 PQ4A, :8094 Zealot (10/10 ZCT1), and :8095 Dragoon cleanly", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-zeratul-diag-"))
    const mockFetch: typeof fetch = (async (input) => {
      const url = String(input)
      if (url.includes(":8093/health")) {
        return new Response(
          JSON.stringify({
            status: "ok",
            backend: "psionic-metal",
            model: "qwen4-35b-a3b",
            mtp_ready: true,
            warm_loras: ["adapter_model.safetensors"],
            max_ctx: 65536
          }),
          { status: 200 }
        )
      }
      if (url.includes(":8094/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            backend: "metal-w8a8",
            model: "zealot-gate-96m-q8-v1",
            base_trunk_loaded: true,
            cartridge_count: 10,
            cartridges: [
              "oa.zealot.route.v3.4c",
              "oa.zealot.route-agy.v2",
              "oa.zealot.verify.v3.8",
              "oa.zealot.flag-sec.v3.7",
              "oa.zealot.flag-bug.v3.3",
              "oa.zealot.evidence.v3.7",
              "oa.zealot.meta-attn.v3.5",
              "oa.zealot.exec-route.v3",
              "oa.zealot.select.v3",
              "oa.zealot.action.v1"
            ]
          }),
          { status: 200 }
        )
      }
      if (url.includes(":8095/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            service: "psionic-dragoon-serve",
            backend: "metal4-w8a8-mpp",
            rssMb: 18,
            tassadar: true,
            models: {
              compact: { loaded: true },
              apply: { loaded: true },
              tassadar: { loaded: true }
            }
          }),
          { status: 200 }
        )
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch

    try {
      const snap = await probeZeratulThreeTierStack({
        homeDir: tmpHome,
        fetchImpl: mockFetch,
        sessionGaCostUsd: 0.14
      })
      expect(snap.pq4a.reachable).toBe(true)
      expect(snap.pq4a.dflashReady).toBe(true)
      expect(snap.pq4a.activeLoras).toEqual(["adapter_model.safetensors"])
      expect(snap.zealot.reachable).toBe(true)
      expect(snap.zealot.cartridgeCount).toBe(10)
      expect(snap.zealot.keyCartridgesPresent).toEqual([
        "action.v1",
        "route-agy.v2",
        "evidence.v3.7",
        "verify.v3.8"
      ])
      expect(snap.dragoon.reachable).toBe(true)
      expect(snap.dragoon.loadedModels).toEqual(["Compact", "Apply", "Tassadar"])

      const report = formatZeratulAgentStatusReport(snap, {
        model: "psionic/zeratul",
        provider: "psionic-local",
        executionStrategy: "zeratul-crafted"
      })
      expect(report).toContain("Tier 1 PQ4A (:8093):")
      expect(report).toContain("DFlash2/MTP")
      expect(report).toContain("10/10 ZCT1 cartridges")
      expect(report).not.toContain("/5 ZCT1")
      expect(report).toContain("Compact, Apply, Tassadar")
      expect(report).toContain("$0.14 GA")

      const docCheck = buildZeratulDoctorCheck(snap, 8)
      expect(docCheck.id).toBe("zeratul-stack")
      expect(docCheck.status).toBe("pass")
      expect(docCheck.summary).toContain("3/3 tiers live")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

describe("Day-to-Day profile, CLI flags, slash commands & Analysis modal (#15171)", () => {
  it("parses --profile and --analysis CLI flags cleanly", () => {
    const ok1 = parseCliArgs(["--profile", "frugal", "--analysis", "-p", "hello"])
    expect(ok1.mode).toBe("print")
    expect(ok1.profile).toBe("frugal")
    expect(ok1.analysis).toBe(true)

    const ok2 = parseCliArgs(["--profile", "max-speed"])
    expect(ok2.mode).toBe("tui")
    expect(ok2.profile).toBe("max-speed")

    const bad = parseCliArgs(["--profile", "turbo"])
    expect(bad.mode).toBe("error")
  })

  it("exposes /profile and /analysis in BUILTIN_SLASH_COMMANDS and clientSessionSlash", () => {
    expect(BUILTIN_SLASH_COMMANDS.some((c) => c.name === "profile")).toBe(true)
    expect(BUILTIN_SLASH_COMMANDS.some((c) => c.name === "analysis")).toBe(true)

    const resProfile = handleClientSlashInput("/profile status", {
      getEndpoint: () => ({
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul",
        executionStrategy: "zeratul-crafted"
      }),
      setEndpoint: () => {},
      getCatalog: () => [],
      getPermissionMode: () => "bypassPermissions",
      setPermissionMode: () => {},
      getReasoningEffort: () => "medium",
      setReasoningEffort: () => {},
      isPersistentMode: () => false,
      setPersistentMode: () => {},
      isCoordinatorMode: () => false,
      setCoordinatorMode: () => {},
      goalStore: new GoalStore({ sessionId: "test", persist: false }),
      commands: BUILTIN_COMMANDS
    })
    expect(resProfile.kind).toBe("output")
    if (resProfile.kind === "output") {
      expect(resProfile.text).toContain("Day-to-Day Profile:")
    }

    const resAnalysis = handleClientSlashInput("/analysis", {
      getEndpoint: () => ({
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul"
      }),
      setEndpoint: () => {},
      getCatalog: () => [],
      getPermissionMode: () => "bypassPermissions",
      setPermissionMode: () => {},
      getReasoningEffort: () => "medium",
      setReasoningEffort: () => {},
      isPersistentMode: () => false,
      setPersistentMode: () => {},
      isCoordinatorMode: () => false,
      setCoordinatorMode: () => {},
      goalStore: new GoalStore({ sessionId: "test", persist: false }),
      commands: BUILTIN_COMMANDS
    })
    expect(resAnalysis.kind).toBe("output")
    if (resAnalysis.kind === "output") {
      expect(resAnalysis.openModal).toBe("analysis")
    }
  })

  it("round-trips Day-to-Day config against daemon endpoint with /api/daytoday/config fallback", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = []
    const mockFetch: typeof fetch = (async (input, init) => {
      const url = String(input)
      calls.push({
        method: init?.method ?? "GET",
        url,
        ...(typeof init?.body === "string" ? { body: init.body } : {})
      })
      if (url.endsWith("/api/plugins/daytoday")) {
        return new Response("not found", { status: 404 })
      }
      if (url.endsWith("/api/daytoday/config")) {
        return new Response(
          JSON.stringify({
            enabled: true,
            profile: "frugal",
            budgetUsd: 2.5,
            updatedAtMs: 123456
          }),
          { status: 200 }
        )
      }
      return new Response("err", { status: 500 })
    }) as typeof fetch

    const ep = { url: "http://127.0.0.1:51999", headers: { Authorization: "Bearer test" } }
    const fetched = await fetchDaemonDayToDayConfig({ endpoint: ep, fetchImpl: mockFetch })
    expect(fetched.profile).toBe("frugal")
    expect(fetched.budgetUsd).toBe(2.5)
    expect(fetched.source).toBe("daemon")

    const updated = await updateDaemonDayToDayConfig(
      { profile: "frugal" },
      { endpoint: ep, fetchImpl: mockFetch }
    )
    expect(updated.ok).toBe(true)
    expect(updated.state.profile).toBe("frugal")
    expect(calls.some((c) => c.url.endsWith("/api/daytoday/config"))).toBe(true)
  })

  it("normalizes ZeratulTrajectoryContractV1 + drives AnalysisModalController 1-key actions", async () => {
    const normalized = normalizeAnalysisReportPayload({
      sessionId: "ses_test",
      turnNumber: 2,
      severity: "warn",
      score: 74,
      bucket: "harness_bug",
      contract: {
        gatesPassed: 5,
        gatesTotal: 6,
        scoreJ: 74,
        gates: [
          { id: "G1_BOUNDED_WM", passed: true },
          { id: "G2_FAST_S1_AND_TOOLS", passed: false, detail: "localToolP95Ms=920" }
        ],
        failedGates: ["G2_FAST_S1_AND_TOOLS"]
      },
      metrics: {
        ttftMs: 650,
        totalMs: 4200,
        decodeTokPerSec: 138,
        cacheHitPct: 78,
        midTurnCompacts: 0,
        rounds: 3,
        toolCalls: 2,
        toolErrors: 0,
        duplicateToolCalls: 0,
        s1LatencyMs: 28,
        s2Escalations: 0,
        gaCostUsd: 0,
        actionZone: "zone2",
        lockedTool: "read",
        model: "psionic/zeratul"
      },
      findings: [
        {
          id: "f1",
          code: "slow_tool",
          severity: "warn",
          title: "Slow local tool",
          detail: "p95 > 500ms"
        }
      ],
      critiqueStatus: "ready",
      critiqueModel: "google/gemini-4-neon",
      critique: {
        summary: "Unpruned grep scanned build artifacts.",
        rootCause: "Missing default ignore flag.",
        suspectedFiles: ["apps/psionic-code/src/tools/grep.ts"],
        fixPrompt: "Prune dist/",
        issueTitle: "Slow grep",
        issueBody: "Details",
        gaCostUsd: 0.012,
        generatedAt: "2026-12-29T20:00:00.000Z"
      },
      config: { enabled: true, model: "google/gemini-4-neon", autoOnAnomaly: true },
      updatedAt: "2026-12-29T20:00:00.000Z"
    })
    expect(normalized).toBeDefined()
    expect(normalized!.contract?.gatesPassed).toBe(5)
    expect(normalized!.contract?.scoreJ).toBe(74)
    expect(normalized!.bucket).toBe("harness_bug")
    expect(formatAnalysisSummaryText(normalized!)).toContain("Gates 5/6 (J=74)")
    expect(formatAnalysisSummaryText(normalized!)).toContain("Bucket: harness_bug")

    const pinGolden = vi.fn(async () => ({ ok: true, id: "gt_test_1", corpusPath: "evals/golden-traces/corpus.jsonl" }))
    const markFucked = vi.fn(async () => ({ ok: true, id: "fr_test_1", bucket: "harness_bug" }))
    const ctrl = new AnalysisModalController({
      sessionId: "ses_test",
      initialReport: normalized,
      actions: {
        refresh: async () => ({ ok: true, report: normalized }),
        runCritique: async () => ({ ok: true, report: normalized }),
        toggleEnabled: async () => ({ ok: true, report: normalized }),
        setModel: async () => ({ ok: true, report: normalized }),
        pinGolden,
        markFucked,
        createFixSession: async () => ({ ok: true, newSessionId: "ses_fix" }),
        fileIssue: async () => ({ ok: true, issueNumber: 15999, issueUrl: "https://github.com/OpenAgentsInc/openagents/issues/15999" })
      }
    })

    ctrl.handleKey({ name: "p", sequence: "p", ctrl: false, meta: false, shift: false })
    await vi.waitFor(() => expect(pinGolden).toHaveBeenCalledTimes(1))
    expect(ctrl.getState().notice).toContain("gt_test_1")

    ctrl.handleKey({ name: "b", sequence: "b", ctrl: false, meta: false, shift: false })
    await vi.waitFor(() => expect(markFucked).toHaveBeenCalledTimes(1))
    expect(ctrl.getState().notice).toContain("fr_test_1")
  })
})
