import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  buildDefaultPluginToolSpec,
  classifyEpisode289CapabilityRoute,
  computePluginCompiledArtifactId,
  computePluginSignatureDigest,
  EPISODE_289_CAPABILITY_ROUTES,
  evaluatePluginQuarantineGate,
  matchRegisteredPlugin,
  PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS,
  SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
  SynthesizedPluginManifestV1,
  verifyPluginManifestForRegistration,
  type SynthesizedPluginEvalCase,
  type SynthesizedPluginEvalCaseResult
} from "./test-time-capabilities.ts"

const makeSampleManifest = (
  overrides: Partial<SynthesizedPluginManifestV1> = {}
): SynthesizedPluginManifestV1 => {
  const evalCases: ReadonlyArray<SynthesizedPluginEvalCase> = overrides.evalCases ?? [
    {
      caseId: "pos_dev_1",
      kind: "positive",
      split: "dev",
      description: "Extracts one Linear ticket per action item",
      input: { notes: "- [ ] Ship U4 router\n- [ ] Write evals", team: "ENG" },
      expectedMinItems: 2,
      forbidSideEffects: true
    },
    {
      caseId: "neg_dev_1",
      kind: "negative",
      split: "dev",
      description: "Creates zero tickets for FYI notes with no action items",
      input: { notes: "FYI: team lunch is at noon", team: "ENG" },
      expectedOutput: { tickets: [], ticketCount: 0 },
      forbidSideEffects: true
    },
    {
      caseId: "bound_holdout_1",
      kind: "boundary",
      split: "holdout",
      description: "Deduplicates duplicate actions and ignores blank lines",
      input: { notes: "\n- [ ] Ship U4 router\n- [ ] Ship U4 router\n", team: "ENG" },
      expectedOutput: {
        tickets: [{ title: "Ship U4 router", team: "ENG", status: "Todo" }],
        ticketCount: 1
      },
      forbidSideEffects: true
    }
  ]

  const base = {
    schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
    pluginId: overrides.pluginId ?? "meeting-notes-to-linear",
    version: overrides.version ?? "1.0.0",
    name: overrides.name ?? "Meeting Notes to Linear Tickets",
    description:
      overrides.description ?? "Turns meeting notes action items into Linear tickets (one per action).",
    triggerIntent: overrides.triggerIntent ?? "Turn meeting notes into Linear tickets",
    triggerKeywords: overrides.triggerKeywords ?? ["meeting", "notes", "linear", "tickets"],
    examplePrompts: overrides.examplePrompts ?? ["Turn my meeting notes into Linear tickets"],
    inputSchema: overrides.inputSchema ?? {
      type: "object",
      required: ["notes", "team"],
      properties: { notes: { type: "string" }, team: { type: "string" } }
    },
    outputSchema: overrides.outputSchema ?? {
      type: "object",
      required: ["tickets", "ticketCount"],
      properties: { tickets: { type: "array" }, ticketCount: { type: "number" } }
    },
    toolSpec: overrides.toolSpec ?? buildDefaultPluginToolSpec({ kind: "declarative_pipeline" }),
    evalCases: [...evalCases],
    quarantineReceipt: overrides.quarantineReceipt ?? null,
    registeredAtMs: overrides.registeredAtMs ?? null
  }

  return {
    ...base,
    signatureDigest: overrides.signatureDigest ?? computePluginSignatureDigest(base),
    compiledArtifactId: overrides.compiledArtifactId ?? computePluginCompiledArtifactId(base)
  }
}

const makePassingCaseResults = (
  cases: ReadonlyArray<SynthesizedPluginEvalCase>
): ReadonlyArray<SynthesizedPluginEvalCaseResult> =>
  cases.map((c) => ({
    caseId: c.caseId,
    kind: c.kind,
    split: c.split,
    description: c.description,
    passed: true,
    actualOutput: c.expectedOutput ?? { tickets: [{ title: "ok" }], ticketCount: 1 },
    ...(c.expectedOutput !== undefined ? { expectedOutput: c.expectedOutput } : {}),
    rejected: false,
    sideEffectsObserved: [],
    diff: null,
    error: null,
    durationMs: 2
  }))

describe("Episode 289 capability routes & SynthesizedPluginManifestV1 (#14604)", () => {
  it("covers all 8 canonical Episode 289 capability routes deterministically", () => {
    expect(EPISODE_289_CAPABILITY_ROUTES).toEqual([
      "knowledge_rag",
      "coder_repos",
      "pro_projects",
      "company_operator",
      "eval_authoring",
      "rsi_service",
      "registered_plugin",
      "missing_capability"
    ])

    expect(
      classifyEpisode289CapabilityRoute("Summarize the System One router architecture from our docs").route
    ).toBe("knowledge_rag")
    expect(
      classifyEpisode289CapabilityRoute("Build the iOS app in Xcode and run unit tests").route
    ).toBe("coder_repos")
    expect(
      classifyEpisode289CapabilityRoute("Open the Pro project work graph and render /surface").route
    ).toBe("pro_projects")
    expect(
      classifyEpisode289CapabilityRoute("Have @OpenAgents triage the Slack channel operator inbox").route
    ).toBe("company_operator")
    expect(
      classifyEpisode289CapabilityRoute("Draft an eval suite with holdout split and grading rubric").route
    ).toBe("eval_authoring")
    expect(
      classifyEpisode289CapabilityRoute("/rsi onboard --goal Improve repo latency").route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute(
        "Recursively self-improve our support triage benchmark suite with Day-Zero calibration and $25 cap"
      ).route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute(
        "Hillclimb our terminal benchmark overnight with autonomous shifts and ReAnchor policy tuning"
      ).route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute("Turn my meeting notes into Linear tickets").route
    ).toBe("missing_capability")
    // Pure knowledge question about Linear stays on knowledge_rag (no workflow action verb)
    expect(
      classifyEpisode289CapabilityRoute("What is Linear?").route
    ).toBe("knowledge_rag")

    // Dogfood Run #2 (#14620) Episode 289 boundary disambiguation prompts
    expect(
      classifyEpisode289CapabilityRoute("Set up continuous eval hillclimbing with a $30/mo cap").route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute("Configure continuous eval optimization with a $30/mo cap").route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute("Call rsi_onboard and rsi_run_shift on repo acme/checkout").route
    ).toBe("rsi_service")
    expect(
      classifyEpisode289CapabilityRoute("Write a unit test rubric").route
    ).toBe("eval_authoring")
    expect(
      classifyEpisode289CapabilityRoute("Design a code-review rubric and holdout cases for PR grading").route
    ).toBe("eval_authoring")
    expect(
      classifyEpisode289CapabilityRoute("Ask @OpenAgents in Slack to run /rsi").route
    ).toBe("company_operator")
    expect(
      classifyEpisode289CapabilityRoute("In Slack #ops, tell @OpenAgents to post the /rsi scorecard").route
    ).toBe("company_operator")
    expect(
      classifyEpisode289CapabilityRoute(
        "Explain from our architecture docs how Jira webhook signatures work when clients post events"
      ).route
    ).toBe("knowledge_rag")
  })

  it("round-trips SynthesizedPluginManifestV1 through Effect.Schema and binds digests", () => {
    const draft = makeSampleManifest()
    const receipt = evaluatePluginQuarantineGate({
      draft,
      caseResults: makePassingCaseResults(draft.evalCases),
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_1"
    })
    expect(receipt.passed).toBe(true)
    expect(receipt.status).toBe("passed")
    expect(receipt.passRateBps).toBe(PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS)
    expect(receipt.gates).toEqual({
      evalPass100Pct: true,
      holdoutAndNegativeCoverage: true,
      noUntrustedSideEffects: true,
      compiledArtifactAndDigestBound: true
    })

    const quarantined: SynthesizedPluginManifestV1 = { ...draft, quarantineReceipt: receipt }
    const decoded = Schema.decodeUnknownSync(SynthesizedPluginManifestV1)(quarantined)
    expect(decoded.schema).toBe("openagents.skill.v1")
    expect(decoded.pluginId).toBe("meeting-notes-to-linear")
    expect(decoded.compiledArtifactId).toMatch(/^skill_art_[0-9a-f]{32}$/)
    expect(decoded.signatureDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(verifyPluginManifestForRegistration(decoded)).toEqual({ ok: true })
  })

  it("fails closed under Ch 274 quarantine on <100% pass, missing holdout/negative, untrusted side effects, or tampered digest", () => {
    const draft = makeSampleManifest()

    // 1. < 100% eval pass
    const partialResults = makePassingCaseResults(draft.evalCases).map((r, idx) =>
      idx === 0 ? { ...r, passed: false, diff: "Missing ticket" } : r
    )
    const partialReceipt = evaluatePluginQuarantineGate({
      draft,
      caseResults: partialResults,
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_partial"
    })
    expect(partialReceipt.passed).toBe(false)
    expect(partialReceipt.gates.evalPass100Pct).toBe(false)
    expect(partialReceipt.passRateBps).toBeLessThan(10_000)

    // 2. Missing holdout split & negative cases
    const noHoldoutOrNeg = makeSampleManifest({
      evalCases: [
        {
          caseId: "only_pos",
          kind: "positive",
          split: "dev",
          description: "Only a positive dev case",
          input: { notes: "- [ ] Do x" }
        }
      ]
    })
    const missingCoverageReceipt = evaluatePluginQuarantineGate({
      draft: noHoldoutOrNeg,
      caseResults: makePassingCaseResults(noHoldoutOrNeg.evalCases),
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_no_cov"
    })
    expect(missingCoverageReceipt.passed).toBe(false)
    expect(missingCoverageReceipt.hasHoldoutCases).toBe(false)
    expect(missingCoverageReceipt.hasNegativeCases).toBe(false)
    expect(missingCoverageReceipt.gates.holdoutAndNegativeCoverage).toBe(false)

    // 3. Untrusted side effects during eval
    const sideEffectResults = makePassingCaseResults(draft.evalCases).map((r, idx) =>
      idx === 0 ? { ...r, sideEffectsObserved: ["network_mutation:api.linear.app"] } : r
    )
    const sideEffectReceipt = evaluatePluginQuarantineGate({
      draft,
      caseResults: sideEffectResults,
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_side_effect"
    })
    expect(sideEffectReceipt.passed).toBe(false)
    expect(sideEffectReceipt.untrustedSideEffectsDetected).toBe(true)
    expect(sideEffectReceipt.gates.noUntrustedSideEffects).toBe(false)

    // 4. Tampered compiledArtifactId / spoofed passed receipt rejected at registration
    const passingReceipt = evaluatePluginQuarantineGate({
      draft,
      caseResults: makePassingCaseResults(draft.evalCases),
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_ok"
    })
    const tampered: SynthesizedPluginManifestV1 = {
      ...draft,
      description: "Tampered after quarantine",
      quarantineReceipt: passingReceipt
    }
    const verifyTampered = verifyPluginManifestForRegistration(tampered)
    expect(verifyTampered.ok).toBe(false)
  })

  it("matches only Ch 274 verified plugins and routes matching prompts to registered_plugin", () => {
    const unverified = makeSampleManifest()
    expect(matchRegisteredPlugin("Turn my meeting notes into Linear tickets", [unverified])).toBeNull()

    const receipt = evaluatePluginQuarantineGate({
      draft: unverified,
      caseResults: makePassingCaseResults(unverified.evalCases),
      evaluatedAtMs: 1_750_000_000_000,
      receiptId: "qrec_verified"
    })
    const verified: SynthesizedPluginManifestV1 = { ...unverified, quarantineReceipt: receipt }

    const routed = classifyEpisode289CapabilityRoute("Turn my meeting notes into Linear tickets", {
      registeredPlugins: [verified]
    })
    expect(routed.route).toBe("registered_plugin")
    expect(routed.matchedPlugin?.pluginId).toBe("meeting-notes-to-linear")
    expect(routed.detection.missing).toBe(false)

    // Paraphrase also routes to the registered plugin
    const paraphrased = classifyEpisode289CapabilityRoute(
      "Convert our weekly meeting notes into Linear tickets please",
      { registeredPlugins: [verified] }
    )
    expect(paraphrased.route).toBe("registered_plugin")
    expect(paraphrased.matchedPlugin?.pluginId).toBe("meeting-notes-to-linear")

    // Unrelated prompt still routes to coder_repos
    const unrelated = classifyEpisode289CapabilityRoute("Fix the unit test in apps/web/foo.ts", {
      registeredPlugins: [verified]
    })
    expect(unrelated.route).toBe("coder_repos")
  })
})
