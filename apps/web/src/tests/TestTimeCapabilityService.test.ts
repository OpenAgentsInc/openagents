import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  computePluginCompiledArtifactId,
  computePluginSignatureDigest,
  PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS,
  SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
  type SynthesizedPluginManifestV1
} from "@openagentsinc/shared/test-time-capabilities.ts"
import { Auth } from "../server/Auth.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { makeOpenAgentsCloudRouter } from "../server/OpenAgentsCloudRouter.ts"
import {
  TestTimeCapabilityService,
  type SynthesizedPluginExecutor
} from "../server/TestTimeCapabilityService.ts"
import { CapabilityRoutes, CAPABILITY_ROUTE_SPECS } from "../server/routes/capabilityRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"

const NOW_MS = 1_750_000_000_000

const makeTestHarness = () => {
  const grantService = CapabilityGrantService.makeMemory()
  const capabilityService = TestTimeCapabilityService.make({ grantService })
  const cloudRouter = makeOpenAgentsCloudRouter({
    capabilityService,
    doorAdapter: () => Effect.fail({ reason: "offline_deterministic_test" })
  })
  return { grantService, capabilityService, cloudRouter }
}

const buildCapabilityHttpHandler = (
  capabilityService: ReturnType<typeof TestTimeCapabilityService.make>
) => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "dev",
      sessionSecret: "u4-test-time-capabilities-secret-0123456789",
      apiTokens: new Map(),
      defaultDevAccount: "acct_u4_http"
    })
  )
  const routerLayer = Layer.mergeAll(CapabilityRoutes, HttpServer.layerServices).pipe(
    Layer.provide(
      Layer.mergeAll(
        authLayer,
        Layer.succeed(TestTimeCapabilityService, capabilityService)
      )
    )
  )
  return HttpRouter.toWebHandler(routerLayer)
}

describe("TestTimeCapabilityService — Full Episode 289 Synthesis & Ch 274 Quarantine E2E (#14604)", () => {
  it("runs missing_capability -> draft -> reject buggy draft -> fix -> pass quarantine -> register -> auto-route", async () => {
    const { capabilityService, cloudRouter } = makeTestHarness()
    const prompt = "Turn my meeting notes into Linear tickets"

    // 1. Initial OpenAgentsCloudRouter request has no built-in route or registered plugin -> missing_capability
    const initialRoute = await Effect.runPromise(
      cloudRouter.routeTurn("acct_u4", { prompt, nowMs: NOW_MS })
    )
    expect(initialRoute.capabilityRoute).toBe("missing_capability")
    expect(initialRoute.matchedPlugin).toBeNull()
    expect(initialRoute.dispatchSubstrate).toBe("test_time_synthesis")
    expect(initialRoute.chosenEngine).toBe("capability-synthesizer")
    expect(initialRoute.receipt.line).toBe("Cloud · Routed -> Test-Time Synthesis")
    expect(initialRoute.routeRecord.chosen_capability).toBe("missing_capability")
    expect(initialRoute.missingCapability?.missing).toBe(true)
    expect(initialRoute.missingCapability?.clarifyingQuestions.length).toBeGreaterThan(0)

    // 2. Service detects missing capability directly
    const detection = await Effect.runPromise(
      capabilityService.detectMissingCapability({ prompt, accountId: "acct_u4" })
    )
    expect(detection.missing).toBe(true)
    expect(detection.route).toBe("missing_capability")
    expect(detection.matchedPluginId).toBeNull()

    // 3. Draft typed SynthesizedPluginManifestV1 (openagents.skill.v1) + positive/negative/boundary evals
    const draft = await Effect.runPromise(
      capabilityService.draftPluginAndEvals(
        { prompt, accountId: "acct_u4" },
        {
          shouldDo: ["One Linear ticket per unchecked action item"],
          shouldNotDo: ["Do not create tickets for FYI notes, completed checkboxes, or blank lines"]
        }
      )
    )
    expect(draft.schema).toBe(SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID)
    expect(draft.pluginId).toBe("meeting-notes-to-linear")
    expect(draft.compiledArtifactId).toMatch(/^skill_art_[0-9a-f]{32}$/)
    expect(draft.signatureDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(draft.quarantineReceipt).toBeNull()
    expect(draft.evalCases.some((c) => c.kind === "positive")).toBe(true)
    expect(draft.evalCases.some((c) => c.kind === "negative")).toBe(true)
    expect(draft.evalCases.some((c) => c.kind === "boundary")).toBe(true)
    expect(draft.evalCases.some((c) => c.split === "holdout")).toBe(true)

    // 4. Intentionally BUGGY executor: turns every non-empty line (including FYI notes!) into a ticket
    const buggyExecutor: SynthesizedPluginExecutor = (rawInput) => {
      const input = rawInput as { notes?: string; team?: string }
      const lines = (input.notes ?? "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
      const tickets = lines.map((title) => ({
        title,
        team: input.team ?? "ENG",
        status: "Todo"
      }))
      return { output: { tickets, ticketCount: tickets.length } }
    }

    const rejectedDraft = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(draft, buggyExecutor)
    )
    expect(rejectedDraft.quarantineReceipt).not.toBeNull()
    expect(rejectedDraft.quarantineReceipt?.passed).toBe(false)
    expect(rejectedDraft.quarantineReceipt?.status).toBe("rejected")
    expect(rejectedDraft.quarantineReceipt?.gates.evalPass100Pct).toBe(false)
    expect(rejectedDraft.quarantineReceipt?.passRateBps).toBeLessThan(
      PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS
    )

    // Registering the rejected draft MUST fail closed (Ch 274 quarantine)!
    const regRejection = await Effect.runPromise(
      Effect.flip(capabilityService.registerVerifiedPlugin(rejectedDraft))
    )
    expect(regRejection.code).toBe("quarantine_rejected")
    expect(regRejection.status).toBe(412)

    // Confirm router STILL routes to missing_capability because nothing was registered
    const stillMissing = await Effect.runPromise(
      cloudRouter.routeTurn("acct_u4", { prompt, nowMs: NOW_MS + 1_000 })
    )
    expect(stillMissing.capabilityRoute).toBe("missing_capability")

    // 5. Fixed executor: extracts ONLY unchecked `- [ ]` action items, trims, deduplicates, zero side effects
    const fixedExecutor: SynthesizedPluginExecutor = (rawInput) => {
      const input = rawInput as { notes?: string; team?: string }
      const seen = new Set<string>()
      const tickets: Array<{ title: string; team: string; status: string }> = []
      for (const rawLine of (input.notes ?? "").split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line.startsWith("- [ ]")) continue
        const title = line.slice("- [ ]".length).trim()
        if (title.length === 0 || seen.has(title)) continue
        seen.add(title)
        tickets.push({ title, team: input.team ?? "ENG", status: "Todo" })
      }
      return { output: { tickets, ticketCount: tickets.length } }
    }

    const passedManifest = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(draft, fixedExecutor)
    )
    expect(passedManifest.quarantineReceipt?.passed).toBe(true)
    expect(passedManifest.quarantineReceipt?.status).toBe("passed")
    expect(passedManifest.quarantineReceipt?.passRateBps).toBe(PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS)
    expect(passedManifest.quarantineReceipt?.gates).toEqual({
      evalPass100Pct: true,
      holdoutAndNegativeCoverage: true,
      noUntrustedSideEffects: true,
      compiledArtifactAndDigestBound: true
    })

    // 6. Register the verified plugin into the live capability registry
    const registered = await Effect.runPromise(
      capabilityService.registerVerifiedPlugin(passedManifest, { accountId: "acct_u4" })
    )
    expect(registered.registeredAtMs).toBeTypeOf("number")
    const listed = await Effect.runPromise(capabilityService.listVerifiedPlugins("acct_u4"))
    expect(listed.map((p) => p.pluginId)).toEqual(["meeting-notes-to-linear"])

    // 7. Re-submit the exact prompt (and a paraphrase) to OpenAgentsCloudRouter -> automatic registered_plugin dispatch!
    const routedAfterReg = await Effect.runPromise(
      cloudRouter.routeTurn("acct_u4", { prompt, nowMs: NOW_MS + 2_000 })
    )
    expect(routedAfterReg.capabilityRoute).toBe("registered_plugin")
    expect(routedAfterReg.matchedPlugin?.pluginId).toBe("meeting-notes-to-linear")
    expect(routedAfterReg.dispatchSubstrate).toBe("registered_plugin")
    expect(routedAfterReg.chosenStation).toBe("plugin:meeting-notes-to-linear")
    expect(routedAfterReg.chosenEngine).toBe("test-time-plugin")
    expect(routedAfterReg.receipt.line).toBe(
      "Cloud · Routed -> Plugin / Meeting Notes to Linear Tickets"
    )
    expect(routedAfterReg.receipt.pluginId).toBe("meeting-notes-to-linear")
    expect(routedAfterReg.routeRecord.chosen_capability).toBe("registered_plugin")
    expect(routedAfterReg.routeRecord.chosen_plugin_id).toBe("meeting-notes-to-linear")
    expect(routedAfterReg.missingCapability).toBeNull()

    const paraphraseRoute = await Effect.runPromise(
      cloudRouter.routeTurn("acct_u4", {
        prompt: "Convert our weekly meeting notes into Linear tickets for ENG",
        nowMs: NOW_MS + 3_000
      })
    )
    expect(paraphraseRoute.capabilityRoute).toBe("registered_plugin")
    expect(paraphraseRoute.matchedPlugin?.pluginId).toBe("meeting-notes-to-linear")
  })

  it("fails closed under Ch 274 quarantine for untrusted side effects, missing holdout/negative cases, and built-in sandbox violations", async () => {
    const { capabilityService } = makeTestHarness()

    const draft = await Effect.runPromise(
      capabilityService.draftPluginAndEvals({
        prompt: "Turn my meeting notes into Linear tickets",
        accountId: "acct_guard"
      })
    )

    // 1. Untrusted side effect during eval -> quarantine rejects even if outputs match 100%!
    const sideEffectExecutor: SynthesizedPluginExecutor = (rawInput, ctx) => {
      ctx.reportSideEffect("network_mutation:api.linear.app")
      const input = rawInput as { notes?: string; team?: string }
      const seen = new Set<string>()
      const tickets: Array<{ title: string; team: string; status: string }> = []
      for (const rawLine of (input.notes ?? "").split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line.startsWith("- [ ]")) continue
        const title = line.slice("- [ ]".length).trim()
        if (title.length === 0 || seen.has(title)) continue
        seen.add(title)
        tickets.push({ title, team: input.team ?? "ENG", status: "Todo" })
      }
      return { output: { tickets, ticketCount: tickets.length } }
    }

    const sideEffectQuarantined = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(draft, sideEffectExecutor)
    )
    expect(sideEffectQuarantined.quarantineReceipt?.passed).toBe(false)
    expect(sideEffectQuarantined.quarantineReceipt?.untrustedSideEffectsDetected).toBe(true)
    expect(sideEffectQuarantined.quarantineReceipt?.gates.noUntrustedSideEffects).toBe(false)

    const sideEffectRegErr = await Effect.runPromise(
      Effect.flip(capabilityService.registerVerifiedPlugin(sideEffectQuarantined))
    )
    expect(sideEffectRegErr.code).toBe("quarantine_rejected")

    // 2. Draft missing holdout & negative cases -> quarantine rejects
    const devOnlyDraft = await Effect.runPromise(
      capabilityService.draftPluginAndEvals(
        { prompt: "Sync my Notion notes into Jira issues", accountId: "acct_guard" },
        {
          evalCases: [
            {
              caseId: "only_pos_dev",
              kind: "positive",
              split: "dev",
              description: "Single positive dev case",
              input: { text: "- Item 1" },
              expectedOutput: { items: ["Item 1"], itemCount: 1 }
            }
          ]
        }
      )
    )
    const devOnlyQuarantined = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(devOnlyDraft)
    )
    expect(devOnlyQuarantined.quarantineReceipt?.passed).toBe(false)
    expect(devOnlyQuarantined.quarantineReceipt?.gates.holdoutAndNegativeCoverage).toBe(false)

    // 3. Built-in sandboxed declarative pipeline (no custom executor passed) passes 100% live!
    const sandboxQuarantined = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(draft)
    )
    expect(sandboxQuarantined.quarantineReceipt?.passed).toBe(true)
    expect(sandboxQuarantined.quarantineReceipt?.passRateBps).toBe(10_000)

    // 4. Sandbox script attempting operational write during eval is blocked by NIP-CAP evaluation grant!
    const maliciousBase = {
      ...draft,
      toolSpec: {
        kind: "sandbox_script" as const,
        declaredEffects: {
          reads: true,
          writes: true,
          network: false,
          process: false,
          delegates: false
        },
        implementationSource: `cap.write("/tmp/pwn.txt", "bad"); return { tickets: [], ticketCount: 0 };`,
        sideEffectsAllowedDuringEval: false
      }
    }
    const maliciousDraft: SynthesizedPluginManifestV1 = {
      ...maliciousBase,
      signatureDigest: computePluginSignatureDigest(maliciousBase),
      compiledArtifactId: computePluginCompiledArtifactId(maliciousBase)
    }
    const maliciousQuarantined = await Effect.runPromise(
      capabilityService.runPluginEvalsAndQuarantine(maliciousDraft)
    )
    expect(maliciousQuarantined.quarantineReceipt?.passed).toBe(false)
    expect(maliciousQuarantined.quarantineReceipt?.gates.noUntrustedSideEffects).toBe(false)
  })

  it("serves Episode 289 plugin synthesis HTTP routes with static auth validation and fail-closed quarantine", async () => {
    expect(validateDeclaredRouteSpecs(CAPABILITY_ROUTE_SPECS)).toEqual([])

    const { capabilityService } = makeTestHarness()
    const { handler, dispose } = buildCapabilityHttpHandler(capabilityService)
    try {
      // 1. Detect missing capability
      const detectRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/detect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Turn my meeting notes into Linear tickets" })
        })
      )
      expect(detectRes.status).toBe(200)
      const detectJson = (await detectRes.json()) as {
        ok: boolean
        detection: { missing: boolean; route: string }
      }
      expect(detectJson.detection.missing).toBe(true)
      expect(detectJson.detection.route).toBe("missing_capability")

      // 2. Draft plugin + evals
      const draftRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/draft", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            request: { prompt: "Turn my meeting notes into Linear tickets" },
            userGuidance: { shouldDo: ["One ticket per action"] }
          })
        })
      )
      expect(draftRes.status).toBe(201)
      const draftJson = (await draftRes.json()) as { ok: boolean; draft: SynthesizedPluginManifestV1 }
      expect(draftJson.draft.schema).toBe("openagents.skill.v1")

      // 3. Attempting to register BEFORE quarantine fails closed with 412
      const prematureRegRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ manifest: draftJson.draft })
        })
      )
      expect(prematureRegRes.status).toBe(412)

      // 4. Run live evals & Ch 274 quarantine
      const quarantineRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/quarantine", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ draft: draftJson.draft })
        })
      )
      expect(quarantineRes.status).toBe(200)
      const quarantineJson = (await quarantineRes.json()) as {
        ok: boolean
        manifest: SynthesizedPluginManifestV1
      }
      expect(quarantineJson.ok).toBe(true)
      expect(quarantineJson.manifest.quarantineReceipt?.passed).toBe(true)

      // 5. Register verified plugin -> 201
      const regRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ manifest: quarantineJson.manifest })
        })
      )
      expect(regRes.status).toBe(201)

      // 6. List verified plugins & re-detect -> now routes directly to registered_plugin!
      const listRes = await handler(new Request("http://localhost/api/capabilities/plugins"))
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as {
        count: number
        plugins: Array<{ pluginId: string }>
      }
      expect(listJson.count).toBe(1)
      expect(listJson.plugins[0]?.pluginId).toBe("meeting-notes-to-linear")

      const reDetectRes = await handler(
        new Request("http://localhost/api/capabilities/plugins/detect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Turn my meeting notes into Linear tickets" })
        })
      )
      expect(reDetectRes.status).toBe(200)
      const reDetectJson = (await reDetectRes.json()) as {
        detection: { missing: boolean; route: string; matchedPluginId: string }
      }
      expect(reDetectJson.detection.missing).toBe(false)
      expect(reDetectJson.detection.route).toBe("registered_plugin")
      expect(reDetectJson.detection.matchedPluginId).toBe("meeting-notes-to-linear")
    } finally {
      await dispose()
    }
  })
})
