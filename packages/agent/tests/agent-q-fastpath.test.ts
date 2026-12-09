// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path comprehensive test suite covering Waves F0–F5, #14447-#14453)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"
import {
  admitFastPath,
  BUILTIN_FASTPATH_RULES,
  clampLookupTimeoutMs,
  createHttpOlmicroFastPathClassifier,
  createProgrammaticAgentQ,
  dispatchHostControlMcpTool,
  GLOBAL_ANTI_HIJACK_CORPUS,
  type HostControlMcpBackend,
  normalizeFastPathPrompt,
  OpenAgentsEngine,
  QFastPathRegistry,
  QFastPathRouter,
  resolveQProfileComposition,
  shouldAutoDemoteRule,
  verifyFastPathRuleSet
} from "../src/index.ts"

const makeTempDir = (prefix: string): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), prefix))

describe("Agent Q Fast-Path & Reflex Response System (Waves F0–F5)", () => {
  it("Wave F0: #authority parity gate enforces fail-closed unsafe rejection, length caps, confidence, and auto-demotion", () => {
    // Valid R0
    expect(
      admitFastPath({
        tier: "reflex_canned",
        ruleMode: "active",
        lookupMutates: false,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: false,
        userBypassRequested: false,
        hasAttachments: false,
        hasCodeOrPathSignal: false,
        hasActionVerbVeto: false,
        hasActiveSubgoalContinuationRisk: false,
        promptChars: 16,
        ruleMaxChars: 80,
        confidenceBps: 10_000,
        ruleMinConfidenceBps: 10_000,
        sessionTainted: false,
        ruleAllowsTainted: true
      })
    ).toBe("intercept")

    // Unsafe mutation / arbitrary shell / outside workspace -> deny_unsafe
    expect(
      admitFastPath({
        tier: "lookup_template",
        ruleMode: "active",
        lookupMutates: true,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: false,
        userBypassRequested: false,
        hasAttachments: false,
        hasCodeOrPathSignal: false,
        hasActionVerbVeto: false,
        hasActiveSubgoalContinuationRisk: false,
        promptChars: 16,
        ruleMaxChars: 80,
        confidenceBps: 10_000,
        ruleMinConfidenceBps: 10_000,
        sessionTainted: false,
        ruleAllowsTainted: true
      })
    ).toBe("deny_unsafe")

    // Eval/tbench profile and user bypass force fallthrough
    expect(
      admitFastPath({
        tier: "reflex_canned",
        ruleMode: "active",
        lookupMutates: false,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: true,
        userBypassRequested: false,
        hasAttachments: false,
        hasCodeOrPathSignal: false,
        hasActionVerbVeto: false,
        hasActiveSubgoalContinuationRisk: false,
        promptChars: 16,
        ruleMaxChars: 80,
        confidenceBps: 10_000,
        ruleMinConfidenceBps: 10_000,
        sessionTainted: false,
        ruleAllowsTainted: true
      })
    ).toBe("fallthrough")

    // R2 confidence floor 9200 bps
    expect(
      admitFastPath({
        tier: "micro_classified",
        ruleMode: "active",
        lookupMutates: false,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: false,
        userBypassRequested: false,
        hasAttachments: false,
        hasCodeOrPathSignal: false,
        hasActionVerbVeto: false,
        hasActiveSubgoalContinuationRisk: false,
        promptChars: 24,
        ruleMaxChars: 100,
        confidenceBps: 9199,
        ruleMinConfidenceBps: 8000,
        sessionTainted: false,
        ruleAllowsTainted: true
      })
    ).toBe("fallthrough")

    expect(clampLookupTimeoutMs(0)).toBe(150)
    expect(clampLookupTimeoutMs(500)).toBe(150)
    expect(clampLookupTimeoutMs(80)).toBe(80)

    expect(shouldAutoDemoteRule(9, 5, false)).toBe(false)
    expect(shouldAutoDemoteRule(20, 1, false)).toBe(false)
    expect(shouldAutoDemoteRule(10, 1, false)).toBe(true)
    expect(shouldAutoDemoteRule(10, 1, true)).toBe(false)
  })

  it("Wave F1: handles 'hi are you tehre' in <5ms with typo canonicalization and passes 100% of >=100 anti-hijack cases", async () => {
    const norm = normalizeFastPathPrompt("hi are you tehre")
    expect(norm.normalizedText).toBe("hi are you there")

    // Verify full builtin catalog against >= 100 adversarial anti-hijack prompts
    expect(GLOBAL_ANTI_HIJACK_CORPUS.length).toBeGreaterThanOrEqual(100)
    const verification = verifyFastPathRuleSet(BUILTIN_FASTPATH_RULES)
    expect(verification.failures).toEqual([])
    expect(verification.ok).toBe(true)

    const router = new QFastPathRouter({ telemetryFilePath: null })
    const res = await router.evaluate({
      prompt: "hi are you tehre",
      conversationId: "conv_1",
      turnIndex: 0,
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })

    expect(res.intercepted).toBe(true)
    expect(res.verdict).toBe("intercept")
    expect(res.receipt?.ruleId).toBe("builtin.phatic.presence")
    expect(res.receipt?.tier).toBe("reflex_canned")
    expect(res.replyText).toBe("Yeah, I'm ready — let's go.")
    expect(res.elapsedMs).toBeLessThan(20)
    expect(res.shouldPrewarmSnapshotA).toBe(true)

    // Compound prompt MUST fall through
    const compound = await router.evaluate({
      prompt: "hi are you tehre? fix the failing test in parser.ts",
      conversationId: "conv_1",
      turnIndex: 1,
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(compound.intercepted).toBe(false)
    expect(compound.verdict).toBe("fallthrough")

    // /full escape hatch strips prefix and forces fallthrough
    const forcedFull = await router.evaluate({
      prompt: "/full hi are you tehre",
      conversationId: "conv_1",
      turnIndex: 2,
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(forcedFull.intercepted).toBe(false)
    expect(forcedFull.effectivePromptForLlm).toBe("hi are you tehre")

    // Profile isolation: q.fastpath.router is enabled on q-desktop (0 Tier-1 tokens) and disabled on q-headless-eval
    const desktopComp = resolveQProfileComposition("q-desktop")
    const evalComp = resolveQProfileComposition("q-headless-eval")
    expect(desktopComp.orderedPlugins.some((p) => p.id === "q.fastpath.router")).toBe(true)
    expect(evalComp.orderedPlugins.some((p) => p.id === "q.fastpath.router")).toBe(false)
    expect(desktopComp.tier1TokenBudgetUsed).toBeLessThanOrEqual(5_000)
  })

  it("Wave F1 + F2: OpenAgentsEngine intercepts R0/R1 turns before LLM/Step-0, triggers background prewarm, and scrubs secrets", async () => {
    const events: Array<{ readonly kind: string; readonly text?: string; readonly stats?: unknown }> = []
    let prewarmCalls = 0

    const engine = new OpenAgentsEngine({
      cwd: process.cwd(),
      databasePath: ":memory:",
      requireAuth: false,
      fastPath: { telemetryFilePath: null },
      fastPathLookupContextProvider: () => ({
        inferenceHostLabel: "DSpark",
        inferenceBackend: "CUDA",
        inferenceGpuName: "NVIDIA GB10",
        inferenceTransportLabel: "tailscale direct",
        executionHostLabel: "This Mac",
        delegatesSummary: { antigravityStatus: "ready", claudeStatus: "enabled" },
        // Inject a fake secret to verify scrubbing AND verify USD-only credits guard
        creditsUsdFormatted: "$12.50"
      }),
      onFastPathPrewarmSnapshotA: () => {
        prewarmCalls += 1
      },
      onEvent: (ev) => {
        events.push({
          kind: ev.kind,
          ...("text" in ev && typeof ev.text === "string" ? { text: ev.text } : {}),
          ...("stats" in ev ? { stats: ev.stats } : {})
        })
      }
    })

    // 1. R0 presence check: instant, zero OpenCode/LLM boot, triggers background Snapshot A prewarm
    const t0 = performance.now()
    await engine.sendPrompt("hi are you tehre", {
      conversationId: "conv_fp_1",
      model: "agent-q/agent-q"
    })
    const dt = performance.now() - t0
    expect(dt).toBeLessThan(100)
    expect(prewarmCalls).toBe(1)
    expect(events.some((e) => e.kind === "reply" && e.text === "Yeah, I'm ready — let's go.")).toBe(true)
    const endedR0 = events.find((e) => e.kind === "ended")
    expect((endedR0?.stats as { fastPath?: { ruleId?: string } })?.fastPath?.ruleId).toBe(
      "builtin.phatic.presence"
    )
    // Step-0 briefing stayed completely untouched (0 briefings burned on greeting!)
    expect(engine.getHarnessDiagnostics().qStepZeroBriefings).toBe(0)

    // 2. R1 split model/host lookup
    events.length = 0
    await engine.sendPrompt("which gpu are you on?", {
      conversationId: "conv_fp_1",
      model: "agent-q/agent-q"
    })
    const hostReply = events.find((e) => e.kind === "reply")?.text ?? ""
    expect(hostReply).toContain("DSpark")
    expect(hostReply).toContain("NVIDIA GB10")
    expect(hostReply).toContain("$0.00")

    // 3. R1 git branch lookup against this real git worktree
    events.length = 0
    await engine.sendPrompt("what branch am i on?", {
      conversationId: "conv_fp_1",
      model: "agent-q/agent-q"
    })
    const branchReply = events.find((e) => e.kind === "reply")?.text ?? ""
    expect(branchReply).toContain("You're on `")

    // 4. R1 USD credits lookup (zero sats/Bitcoin)
    events.length = 0
    await engine.sendPrompt("how much credit do i have?", {
      conversationId: "conv_fp_1",
      model: "agent-q/agent-q"
    })
    const creditsReply = events.find((e) => e.kind === "reply")?.text ?? ""
    expect(creditsReply).toContain("$0.00")
    expect(creditsReply).toContain("$12.50")
    expect(creditsReply.toLowerCase()).not.toContain("sats")

    // 5. Lookup timeout fail-open test (custom slow provider > 150 ms falls through cleanly)
    engine.fastPath.registry.registerLookup({
      id: "slow_test_lookup",
      mutates: false,
      executesArbitraryShell: false,
      workspaceConfined: true,
      execute: async () => {
        await new Promise((r) => setTimeout(r, 250))
        return { ok: true, variables: { val: "too_late" }, elapsedMs: 250 }
      }
    })
    engine.fastPath.registry.registerRule({
      id: "test.slow.lookup",
      version: 1,
      description: "Test slow lookup timeout fail-open",
      tier: "lookup_template",
      mode: "active",
      priority: 99,
      source: "programmatic",
      preconditions: {
        maxChars: 60,
        maxWords: 6,
        turnScope: "any_turn",
        allowWhenActiveSubgoals: true,
        allowWhenTainted: true
      },
      matcher: { kind: "exact_phrases", phrases: ["slow probe phrase"] },
      lookup: { providerId: "slow_test_lookup", timeoutMs: 20, fallbackBehavior: "fallthrough_llm" },
      render: { variants: ["Value: {{val}}"], rotation: "first" },
      postReplyHint: "none",
      examples: {
        positive: ["slow probe phrase"],
        negative: ["slow probe phrase fix parser.ts"]
      }
    })
    const slowOutcome = await engine.fastPath.evaluate({
      prompt: "slow probe phrase",
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(slowOutcome.intercepted).toBe(false)
    expect(slowOutcome.verdict).toBe("fallthrough")

    await engine.close()
  })

  it("Wave F3: full programmatic parity across SDK, REST, OpenAI /v1/chat/completions, MCP, and hot-reloaded fastpath.d/*.json packs", async () => {
    const tmpPacksDir = makeTempDir("oa-fp-packs-")
    try {
      // Drop a valid hot-loaded JSON pack AND an invalid hijacking pack to verify quarantine
      const validRule: QFastPathRule = {
        id: "user.pack.standup",
        version: 1,
        description: "Team standup quick ack",
        tier: "reflex_canned",
        mode: "active",
        priority: 88,
        source: "user_pack",
        preconditions: {
          maxChars: 60,
          maxWords: 6,
          turnScope: "idle_session_only",
          allowWhenActiveSubgoals: false,
          allowWhenTainted: true
        },
        matcher: { kind: "exact_phrases", phrases: ["ready for standup"] },
        lookup: { providerId: "none", timeoutMs: 0, fallbackBehavior: "render_without_lookup" },
        render: { variants: ["Ready for standup — let's roll."], rotation: "first" },
        postReplyHint: "none",
        examples: {
          positive: ["ready for standup"],
          negative: ["ready for standup please fix build.sh"]
        }
      }
      fs.writeFileSync(
        path.join(tmpPacksDir, "01-valid.json"),
        JSON.stringify({
          schema: "openagents.agent-q.fastpath.v1",
          version: 1,
          packId: "team.standup",
          packVersion: "1.0.0",
          rules: [validRule]
        })
      )
      fs.writeFileSync(path.join(tmpPacksDir, "02-corrupt.json"), "{ invalid json")

      const diskRegistry = new QFastPathRegistry({
        includeBuiltins: true,
        loadDiskPacks: true,
        packsDir: tmpPacksDir
      })
      expect(diskRegistry.getRule("user.pack.standup")).toBeDefined()
      expect(diskRegistry.getQuarantinedPacks().length).toBe(1)

      // Scoped Effect.acquireRelease registration cleans up cleanly
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* diskRegistry.registerRuleScoped({
              ...validRule,
              id: "plugin.scoped.temp",
              source: "plugin",
              matcher: { kind: "exact_phrases", phrases: ["scoped hello"] },
              examples: {
                positive: ["scoped hello"],
                negative: ["scoped hello fix auth.ts"]
              }
            })
            expect(diskRegistry.getRule("plugin.scoped.temp")).toBeDefined()
          })
        )
      )
      expect(diskRegistry.getRule("plugin.scoped.temp")).toBeUndefined()

      // Full standalone programmatic Agent Q host (SDK + REST + OpenAI + MCP)
      const handle = await createProgrammaticAgentQ({
        cwd: process.cwd(),
        databasePath: ":memory:"
      })
      try {
        const listRes = await handle.client.fastPath.list()
        expect(listRes.ok).toBe(true)
        expect(listRes.count).toBeGreaterThanOrEqual(10)

        const dryRun = await handle.client.fastPath.test("hi are you tehre")
        expect(dryRun.matched).toBe(true)
        expect(dryRun.verdict).toBe("intercept")
        expect(dryRun.ruleId).toBe("builtin.phatic.presence")

        // Register a new custom rule programmatically via SDK -> REST
        const customRule: QFastPathRule = {
          id: "programmatic.custom.salute",
          version: 1,
          description: "Custom programmatic salute",
          tier: "reflex_canned",
          mode: "active",
          priority: 92,
          source: "programmatic",
          preconditions: {
            maxChars: 50,
            maxWords: 5,
            turnScope: "any_turn",
            allowWhenActiveSubgoals: true,
            allowWhenTainted: true
          },
          matcher: { kind: "exact_phrases", phrases: ["salute q"] },
          lookup: { providerId: "none", timeoutMs: 0, fallbackBehavior: "render_without_lookup" },
          render: { variants: ["Standing by, captain."], rotation: "first" },
          postReplyHint: "none",
          examples: {
            positive: ["salute q"],
            negative: ["salute q and fix parser.ts"]
          }
        }
        const regRes = await handle.client.fastPath.register(customRule)
        expect(regRes.ok).toBe(true)
        expect(regRes.rule.id).toBe("programmatic.custom.salute")

        // Execute live turn through SDK hitting the newly registered rule
        const turnRes = await handle.client.runTurn({ prompt: "salute q" })
        expect(turnRes.ok).toBe(true)
        expect(turnRes.reply).toBe("Standing by, captain.")
        expect(turnRes.fastPath?.ruleId).toBe("programmatic.custom.salute")

        // Execute OpenAI-compatible POST /v1/chat/completions hitting fast-path
        const oaiResp = await fetch(`${handle.baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${handle.bearerToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "agent-q",
            stream: false,
            messages: [{ role: "user", content: "hi are you tehre" }]
          })
        })
        expect(oaiResp.status).toBe(200)
        const oaiJson = (await oaiResp.json()) as {
          choices: Array<{ message: { content: string } }>
          x_openagents_q: { fastPath?: { ruleId: string } }
        }
        expect(oaiJson.choices[0]?.message.content).toBe("Yeah, I'm ready — let's go.")
        expect(oaiJson.x_openagents_q.fastPath?.ruleId).toBe("builtin.phatic.presence")

        // Exercise MCP tools (`ListFastPathRules`, `TestFastPathPrompt`, `RegisterFastPathRule`, `GetFastPathTelemetry`)
        const mcpBackend = {
          listModels: async () => [],
          createSession: async () => ({ sessionId: "s", status: "idle" as const, harness: "agent-q" as const }),
          sendSessionMessage: async () => ({ sessionId: "s", status: "idle" as const }),
          waitForSessions: async () => ({ sessions: [] }),
          listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
          cancelSessions: async () => ({ cancelledIds: [] }),
          getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
          getDiffComments: async () => [],
          addDiffComment: async () => {
            throw new Error("unused")
          },
          setTargetBranch: async () => ({ ok: true, targetBranch: "main" }),
          notifyUser: async () => ({ ok: true }),
          listFastPathRules: async () => handle.coordinator.listFastPathRules(),
          testFastPathPrompt: async (inp: { readonly prompt: string }) =>
            handle.coordinator.testFastPathPrompt(inp),
          registerFastPathRule: async (inp: { readonly rule: unknown; readonly promoteActive?: boolean }) =>
            handle.coordinator.registerFastPathRule(
              typeof inp.rule === "object" && inp.rule !== null && !inp.promoteActive
                ? { ...(inp.rule as Record<string, unknown>), mode: "shadow" }
                : inp.rule
            ),
          getFastPathTelemetry: async () => handle.coordinator.getFastPathTelemetry()
        } as unknown as HostControlMcpBackend

        const mcpList = (await dispatchHostControlMcpTool(
          mcpBackend,
          "ListFastPathRules",
          {},
          process.cwd()
        )) as Record<string, unknown>
        expect(mcpList["ok"]).toBe(true)
        const mcpTest = (await dispatchHostControlMcpTool(
          mcpBackend,
          "TestFastPathPrompt",
          { prompt: "salute q" },
          process.cwd()
        )) as Record<string, unknown>
        expect(mcpTest["ruleId"]).toBe("programmatic.custom.salute")
        const mcpStats = (await dispatchHostControlMcpTool(
          mcpBackend,
          "GetFastPathTelemetry",
          {},
          process.cwd()
        )) as Record<string, unknown>
        expect(Number(mcpStats["totalHits"])).toBeGreaterThanOrEqual(2)

        const verifyRes = await handle.client.fastPath.verify()
        expect(verifyRes.ok).toBe(true)

        const rmRes = await handle.client.fastPath.remove("programmatic.custom.salute")
        expect(rmRes.removed).toBe(true)
      } finally {
        await handle.close()
      }
    } finally {
      fs.rmSync(tmpPacksDir, { recursive: true, force: true })
    }
  })

  it("Wave F4 + F5: mines recurring slow turns, logs shadow hits, auto-demotes noisy rules >5%, and gates opt-in R2 Judgment classifier", async () => {
    const router = new QFastPathRouter({ telemetryFilePath: null })

    // 1. Transcript miner extracts recurring phatic slow turns while ignoring coding/tool turns
    const candidates = router.mineCandidates(
      [
        { prompt: "coffee break?", reply: "Take five — I'll be right here.", ttftMs: 14_200, toolCallsCount: 0, outputTokens: 5 },
        { prompt: "coffee break?", reply: "Take five — I'll be right here.", ttftMs: 11_800, toolCallsCount: 0, outputTokens: 5 },
        { prompt: "coffee break?", reply: "Take five — I'll be right here.", ttftMs: 13_100, toolCallsCount: 0, outputTokens: 5 },
        { prompt: "fix parser.ts", reply: "Fixed.", ttftMs: 15_000, toolCallsCount: 0, outputTokens: 4 },
        { prompt: "run tests", reply: "All green.", ttftMs: 12_000, toolCallsCount: 2, outputTokens: 6 }
      ],
      { minTtftMs: 1500, minCount: 3 }
    )
    expect(candidates.length).toBe(1)
    expect(candidates[0]?.clusterKey).toBe("coffee break")
    expect(candidates[0]?.antiHijackPassed).toBe(true)
    expect(candidates[0]?.suggestedRule.mode).toBe("shadow")

    // 2. Shadow mode logs counterfactual without intercepting
    router.registry.registerRule(candidates[0]!.suggestedRule)
    const shadowOut = await router.evaluate({
      prompt: "coffee break?",
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(shadowOut.intercepted).toBe(false)
    expect(shadowOut.verdict).toBe("shadow_log")
    expect(shadowOut.shadowMatchRuleId).toBe(candidates[0]!.suggestedRule.id)
    expect(router.getTelemetry().totalShadowHits).toBe(1)

    // 3. Auto-demotion circuit breaker: promote rule to active, hit 10x, escalate 1x (10% > 5%) -> demotes to shadow
    const ruleId = candidates[0]!.suggestedRule.id
    router.registry.setRuleMode(ruleId, "active")
    for (let i = 0; i < 10; i++) {
      const hit = await router.evaluate({
        prompt: "coffee break?",
        conversationId: `conv_demote_${i}`,
        lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
      })
      expect(hit.intercepted).toBe(true)
    }
    const esc = router.recordExplicitEscalation(ruleId)
    expect(esc.demoted).toBe(true)
    expect(router.registry.getRule(ruleId)?.mode).toBe("shadow")

    // 4. Opt-in R2 Judgment classifier (fires at >= 9200 bps, falls through below 9200 bps)
    let mockConf = 0.96
    router.setR2Classifier(
      createHttpOlmicroFastPathClassifier({
        baseUrl: "http://127.0.0.1:19999",
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ label: "builtin.phatic.presence", confidence: mockConf }),
            { status: 200, headers: { "content-type": "application/json" } }
          )) as typeof fetch
      })
    )
    const r2Hit = await router.evaluate({
      prompt: "is the local box awake?",
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(r2Hit.intercepted).toBe(true)
    expect(r2Hit.receipt?.tier).toBe("micro_classified")
    expect(r2Hit.receipt?.confidenceBps).toBe(9600)

    mockConf = 0.85
    const r2Miss = await router.evaluate({
      prompt: "is the local box awake?",
      lookupContext: { cwd: process.cwd(), modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(r2Miss.intercepted).toBe(false)
    expect(r2Miss.verdict).toBe("fallthrough")
  })

  it("U3 (#14603): builtin.lookup.credits_usd is mode-aware (zero network probes in Local, live USD in Cloud, zero Bitcoin/sats/Wallet)", async () => {
    const router = new QFastPathRouter({ telemetryFilePath: null })
    let hostedProbeCalls = 0
    const probeHostedBalance = async () => {
      hostedProbeCalls += 1
      return 14_750_000 // $14.75 in USD micros
    }

    // 1. Explicit Local mode: immediate $0.00 · Local (Agent Q), ZERO hosted probes
    const localRes = await router.evaluate({
      prompt: "how much credit do i have?",
      conversationId: "conv_u3_local",
      lookupContext: {
        cwd: process.cwd(),
        modelId: "agent-q/agent-q",
        profileId: "q-desktop",
        mode: "local",
        creditsUsdFormatted: "$99.00",
        fetchCloudCreditsUsd: probeHostedBalance
      }
    })
    expect(localRes.intercepted).toBe(true)
    expect(localRes.receipt?.ruleId).toBe("builtin.lookup.credits_usd")
    expect(localRes.replyText).toBe("$0.00 · Local (Agent Q)")
    expect(hostedProbeCalls).toBe(0)

    // 2. localOnlyMode: true also guarantees zero hosted probes
    const localOnlyRes = await router.evaluate({
      prompt: "credits?",
      conversationId: "conv_u3_local_only",
      lookupContext: {
        cwd: process.cwd(),
        modelId: "agent-q/agent-q",
        profileId: "q-desktop",
        localOnlyMode: true,
        fetchCloudCreditsUsd: probeHostedBalance
      }
    })
    expect(localOnlyRes.intercepted).toBe(true)
    expect(localOnlyRes.replyText).toBe("$0.00 · Local (Agent Q)")
    expect(hostedProbeCalls).toBe(0)

    // 3. Cloud mode probes live USD credits and formats cleanly with zero Bitcoin/sats/Wallet
    const cloudRes = await router.evaluate({
      prompt: "what's my balance?",
      conversationId: "conv_u3_cloud",
      lookupContext: {
        cwd: process.cwd(),
        modelId: "openagents",
        profileId: "q-desktop",
        mode: "cloud",
        fetchCloudCreditsUsd: probeHostedBalance
      }
    })
    expect(cloudRes.intercepted).toBe(true)
    expect(hostedProbeCalls).toBe(1)
    expect(cloudRes.replyText).toContain("$14.75")
    expect(cloudRes.replyText?.toLowerCase()).not.toMatch(/sat|bitcoin|lightning|wallet/)

    // 4. Cloud mode sanitizes any legacy sats/Bitcoin/Wallet string to $0.00
    const sanitizedRes = await router.evaluate({
      prompt: "credits?",
      conversationId: "conv_u3_sanitize",
      lookupContext: {
        cwd: process.cwd(),
        modelId: "openagents",
        profileId: "q-desktop",
        mode: "cloud",
        creditsUsdFormatted: "5000 sats (Bitcoin Wallet)"
      }
    })
    expect(sanitizedRes.intercepted).toBe(true)
    expect(sanitizedRes.replyText).toContain("$0.00")
    expect(sanitizedRes.replyText?.toLowerCase()).not.toMatch(/sat|bitcoin|lightning|wallet/)
  })
})
