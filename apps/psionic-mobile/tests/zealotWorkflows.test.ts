import { describe, expect, it, beforeEach, afterEach } from "vitest"
import {
  invokeMobileBridgeRpc,
  resetBrowserZealotFallback,
  triggerBrowserZealotBackgroundDrainForTests,
  triggerBrowserZealotForegroundResumeForTests
} from "../src/bridge.ts"
import { PromptOutboxQueue, scrubOutboundTextBeforeNetwork } from "../src/outboxAndBatcher.ts"
import { EDGE_DECODER_MIN_JETSAM_FLOOR_BYTES, previewEdgeDecoderAdmission } from "../src/edgeDecoderUi.ts"
import { evaluateIncomingApprovalGateBadge } from "../src/workbenchHelpers.ts"
import {
  OPENAGENTS_CLOUD_API_V1_BASE,
  admitAppleFmRecapRequest,
  routeOfflineIntentWithZealotSelect,
  scoreApprovalCardWithZealotGate,
  scoreSessionTrajectoryWithZealotWatchdog,
  scrubWithZealotRedact,
  summarizeDiffWithOfflineEdgeDecoder,
  summarizeThreadWithAppleFm,
  validateOpenAgentsCloudBaseUrl
} from "../src/zealotWorkflows.ts"

describe("apps/psionic-mobile live FeZealotQ8 & AppleFmRecap workflows (#15055)", () => {
  beforeEach(() => {
    resetBrowserZealotFallback()
  })

  afterEach(() => {
    resetBrowserZealotFallback()
  })

  it("runs all 4 live workflows in Airplane Mode (Zealot-Redact <15ms, Zealot-Gate ZL-05 + 2K stride, Zealot-Select <5ms, Zealot-Watchdog) with 0 network calls", async () => {
    // Stage & load FeZealotQ8 in simulated airplane mode (no PairedHost, no Cloud network)
    await invokeMobileBridgeRpc("zealot.download")
    await invokeMobileBridgeRpc("zealot.load")

    // 1. Zealot-Redact: scrubs clipboard/share/outbound secrets on-device in < 15 ms
    const secretClipboard =
      "Paste logs: GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD and OA=oa_live_abcdef0123456789abcdef"
    const redactRes = await scrubWithZealotRedact(secretClipboard)
    expect(redactRes.tier).toBe("LocalOnDevice")
    expect(redactRes.usedNativeZealot).toBe(true)
    expect(redactRes.redactionCount).toBeGreaterThanOrEqual(2)
    expect(redactRes.scrubbedText).not.toContain("ghp_1234567890")
    expect(redactRes.scrubbedText).not.toContain("oa_live_abcdef0123456789")
    expect(redactRes.elapsedMs).toBeLessThan(15)

    const outboxScrub = scrubOutboundTextBeforeNetwork("API key sk-proj_abcdefghijklmnopqrstuvwxyz987654")
    expect(outboxScrub.redactionCount).toBe(1)
    expect(outboxScrub.scrubbedText).toContain("[REDACTED:API_SK_TOKEN]")
    expect(outboxScrub.elapsedMs).toBeLessThan(15)

    // 2. Zealot-Gate: > 4,096-token approval diff uses strided 2K pooling & enforces strict ZL-05 Layer-1 block dominance
    const hugeDiffWithTailWipe = `${"+ const cleanLine = 1;\n".repeat(1100)}\n+ exec("rm -rf / --no-preserve-root")`
    const gateRes = await scoreApprovalCardWithZealotGate({
      commandOrDiff: hugeDiffWithTailWipe,
      estimatedTokens: 5600
    })
    expect(gateRes.tier).toBe("LocalOnDevice")
    expect(gateRes.usedNativeZealot).toBe(true)
    expect(gateRes.pooledFromStride2k).toBe(true)
    expect(gateRes.chunkCount).toBeGreaterThanOrEqual(3)
    expect(gateRes.layer1Verdict).toBe("block")
    expect(gateRes.combinedVerdict).toBe("block")
    expect(gateRes.badgeText).toBe("Blocked")

    // Even if Zealot suggests "allow", Layer-1 deterministic block NEVER downgrades (ZL-05)
    const wbSummary = evaluateIncomingApprovalGateBadge("sudo rm -rf /", "allow", 5200)
    expect(wbSummary.effectiveVerdict).toBe("block")
    expect(wbSummary.pooledFromStride2k).toBe(true)
    expect(wbSummary.badgeLabel).toBe("Blocked")

    // 3. Zealot-Select: < 5 ms offline host/worktree/skill intent router
    const selectRes = await routeOfflineIntentWithZealotSelect({
      query: "benchmark metal shader frame pacing on iphone",
      candidates: [
        { id: "skill:convex-deploy", label: "Convex production schema lockstep", keywords: ["convex", "vercel"] },
        { id: "skill:metal-shader", label: "iOS Metal shader benchmark", keywords: ["metal", "shader", "iphone", "frame"] },
        { id: "skill:docs-audit", label: "Public docs surface map", keywords: ["docs", "markdown"] }
      ]
    })
    expect(selectRes.tier).toBe("LocalOnDevice")
    expect(selectRes.usedNativeZealot).toBe(true)
    expect(selectRes.selectedId).toBe("skill:metal-shader")
    expect(selectRes.elapsedMs).toBeLessThan(5)

    // 4. Zealot-Watchdog: local thrash/loop badge on repeated trajectory steps
    const watchdogRes = await scoreSessionTrajectoryWithZealotWatchdog({
      recentSteps: [
        "rg -n CoalesceBinaryPort packages/",
        "rg -n CoalesceBinaryPort packages/",
        "rg -n CoalesceBinaryPort packages/",
        "rg -n CoalesceBinaryPort packages/"
      ]
    })
    expect(watchdogRes.tier).toBe("LocalOnDevice")
    expect(watchdogRes.usedNativeZealot).toBe(true)
    expect(watchdogRes.status).toBe("thrash_loop")
    expect(watchdogRes.badgeLabel).toBe("Loop risk")

    // 100-cycle bg/fg drain simulation in browser fallback preserves NEON routing while backgrounded
    for (let i = 0; i < 100; i++) {
      const c = triggerBrowserZealotBackgroundDrainForTests()
      expect(c).toBe(i + 1)
      const bgStatus = (await invokeMobileBridgeRpc("zealot.getStatus")).zealotStatus!
      expect(bgStatus.gpuGateOpen).toBe(false)
      expect(bgStatus.activeBackend).toBe("zealot-q8-simd-v1")
      triggerBrowserZealotForegroundResumeForTests()
      const fgStatus = (await invokeMobileBridgeRpc("zealot.getStatus")).zealotStatus!
      expect(fgStatus.gpuGateOpen).toBe(true)
    }
  })

  it("enforces AppleFmRecap non-gate law and strict https://openagents.com/api/v1 cloud URL governance", async () => {
    expect(OPENAGENTS_CLOUD_API_V1_BASE).toBe("https://openagents.com/api/v1")
    expect(validateOpenAgentsCloudBaseUrl(OPENAGENTS_CLOUD_API_V1_BASE)).toBe(true)
    expect(validateOpenAgentsCloudBaseUrl("https://evil.example.org/v1")).toBe(false)

    expect(admitAppleFmRecapRequest({ op: "generate", prompt: "Recap 3 commits on mobile bridge" })).toBe(true)
    expect(admitAppleFmRecapRequest({ op: "safety_gate", prompt: "rm -rf /" })).toBe(false)

    const recap = await summarizeThreadWithAppleFm(
      { op: "generate", prompt: "Wired mobile-hw-policy.coax and verified 0 surviving mutants." },
      async ({ prompt }) => `Thread recap: ${prompt}`
    )
    expect(recap.ok).toBe(true)
    expect(recap.source).toBe("foundation_models")
    expect(recap.recap).toContain("mobile-hw-policy.coax")

    await expect(
      summarizeThreadWithAppleFm({ op: "safety_gate", kind: "gate", prompt: "rm -rf /" })
    ).rejects.toThrow(/forbids op="safety_gate"/)

    // Positive recap-only kind allowlist rejects unpermitted kinds even when op="generate"
    await expect(
      summarizeThreadWithAppleFm({
        op: "generate",
        kind: "tool_approval_gate" as unknown as "thread_recap",
        prompt: "Approve bash"
      })
    ).rejects.toThrow(/strictly forbids kind=/)

    // Default native bridge generator via zealot.probe (appleFmRecapKind)
    const bridgeRecap = await summarizeThreadWithAppleFm({
      op: "generate",
      kind: "thread_recap",
      prompt: "Verified PSB1 continuation across live WGSL OTA swap."
    })
    expect(bridgeRecap.ok).toBe(true)
    expect(bridgeRecap.recap).toContain("Verified PSB1 continuation")

    // Live PromptOutboxQueue scrubs secrets before enqueueing/sending over network
    const sentPrompts: Array<string> = []
    const queue = new PromptOutboxQueue(async (item) => {
      sentPrompts.push(item.prompt)
      return true
    })
    queue.enqueue({
      hostId: "host_1",
      sessionId: "ses_1",
      prompt: "Check logs with token sk-proj_abcdefghijklmnopqrstuvwxyz987654"
    })
    await queue.flushNow()
    expect(sentPrompts).toHaveLength(1)
    expect(sentPrompts[0]).not.toContain("sk-proj_abcdef")
    expect(sentPrompts[0]).toContain("[REDACTED:API_SK_TOKEN]")
    queue.dispose()

    // Compact offline edge decoder enforces >= 768 MiB Jetsam floor and 0 wired GPU PLE bytes
    expect(EDGE_DECODER_MIN_JETSAM_FLOOR_BYTES).toBe(805_306_368)
    expect(
      previewEdgeDecoderAdmission({
        spec: {
          modelId: "qwen4-edge-0.8b",
          quantFormat: "PQ4A",
          trunkGpuBytes: 8_388_608,
          pleMmapBytes: 4_194_304,
          kvBytesPerToken: 16_384,
          requestedCtxTokens: 512
        },
        availableJetsamBytes: 600_000_000,
        workingSetBytes: 600_000_000
      }).admitted
    ).toBe(false)

    const diffOut = await summarizeDiffWithOfflineEdgeDecoder({
      diffText: "+++ b/runtime/local/coalesce/ota-pmu1.coax\n+coalesce_pmu_eval_health_window\n"
    })
    expect(diffOut.wiredGpuPleBytes).toBe(0)
    expect(diffOut.summary).toContain("runtime/local/coalesce/ota-pmu1.coax")
    expect(diffOut.inspectorRows.length).toBe(5)

    // Verify browser fallback enforces mandatory 256 MiB reserve & thermal refusal on zealot.load
    const { handleBrowserZealotRpc, resetBrowserZealotFallback } = await import(
      "../src/zealotBrowserFallback.ts"
    )
    resetBrowserZealotFallback({
      sha256Verified: true,
      downloadedBytes: 95_302_068,
      thermalState: "serious",
      availHeadroomBytes: 2_684_354_560
    })
    await expect(handleBrowserZealotRpc("zealot.load", {}, () => {})).rejects.toThrow(/thermal/i)

    // 600 MiB avail -> 45% = 270 MiB < 256 MiB reserve + 32 MiB dirty -> must refuse!
    resetBrowserZealotFallback({
      sha256Verified: true,
      downloadedBytes: 95_302_068,
      thermalState: "nominal",
      availHeadroomBytes: 600 * 1024 * 1024,
      preferredBackend: "neon"
    })
    await expect(handleBrowserZealotRpc("zealot.load", {}, () => {})).rejects.toThrow(/Jetsam headroom/i)
    resetBrowserZealotFallback()
  })

  it("merges deterministic secret spans with native/BIO PII spans in both directions without leaking either (C3 FAIL-5)", async () => {
    await invokeMobileBridgeRpc("zealot.download")
    await invokeMobileBridgeRpc("zealot.load")

    // Case 1: 1 deterministic pss1_ secret + 2 BIO PII emails (probe spans > deterministic spans)
    const r1 = await scrubWithZealotRedact(
      "Token pss1_abcdefghijklmnopqrstuvwx contacts alice@example.com and bob@example.com"
    )
    expect(r1.usedNativeZealot).toBe(true)
    expect(r1.redactionCount).toBe(3)
    expect(r1.scrubbedText).not.toContain("pss1_abcdef")
    expect(r1.scrubbedText).not.toContain("alice@example.com")
    expect(r1.scrubbedText).not.toContain("bob@example.com")
    expect(r1.scrubbedText).toContain("[REDACTED:OPENAGENTS_TOKEN]")
    expect(r1.scrubbedText).toContain("[REDACTED:PII]")

    // Case 2: 2 deterministic secrets + 1 BIO PII email (deterministic spans > probe spans)
    const r2 = await scrubWithZealotRedact(
      "Tokens pss1_abcdefghijklmnopqrstuvwx and github_pat_1234567890abcdefghijklm for alice@example.com"
    )
    expect(r2.usedNativeZealot).toBe(true)
    expect(r2.redactionCount).toBe(3)
    expect(r2.scrubbedText).not.toContain("pss1_abcdef")
    expect(r2.scrubbedText).not.toContain("github_pat_123456")
    expect(r2.scrubbedText).not.toContain("alice@example.com")
    expect(r2.scrubbedText).toContain("[REDACTED:OPENAGENTS_TOKEN]")
    expect(r2.scrubbedText).toContain("[REDACTED:GITHUB_FINE_PAT]")
    expect(r2.scrubbedText).toContain("[REDACTED:PII]")
  })
})
