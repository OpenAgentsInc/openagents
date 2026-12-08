import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  formatUsdCreditsMicros,
  isValidSha256Hex,
  RsiBenchmarkSynthesizer,
  RsiBenchmarkSynthError,
  type RsiScorerRunnerApi,
  type SynthesizedBenchmarkBundle
} from "../server/RsiBenchmarkSynthesizer.ts"

const provideMemSynth = <A, E>(
  effect: Effect.Effect<A, E, RsiBenchmarkSynthesizer>,
  scorerRunner?: RsiScorerRunnerApi | undefined
) => {
  const memFs = makeMemoryFileSystem()
  const synthLayer = RsiBenchmarkSynthesizer.makeLayer({ scorerRunner }).pipe(
    Layer.provide(memFs.layer)
  )
  return {
    memFs,
    program: effect.pipe(Effect.provide(synthLayer))
  }
}

const assertValidStratifiedBundle = (
  bundle: SynthesizedBenchmarkBundle,
  expectedTotalCases: number
): void => {
  const { contract, splits } = bundle
  expect(bundle.benchmarkId.startsWith("rsib_")).toBe(true)
  expect(contract.scaffoldId.length).toBeGreaterThanOrEqual(3)
  expect(contract.scaffoldId.length).toBeLessThanOrEqual(48)
  expect(isValidSha256Hex(contract.casesSha256)).toBe(true)
  expect(isValidSha256Hex(contract.scorerSha256)).toBe(true)
  expect(isValidSha256Hex(contract.policySha256)).toBe(true)

  expect(splits.dev.length).toBeGreaterThanOrEqual(1)
  expect(splits.confirm.length).toBeGreaterThanOrEqual(1)
  expect(splits.vault.length).toBeGreaterThanOrEqual(1)
  expect(splits.dev.length + splits.confirm.length + splits.vault.length).toBe(expectedTotalCases)

  expect(contract.devCaseCount).toBe(splits.dev.length)
  expect(contract.confirmCaseCount).toBe(splits.confirm.length)
  expect(contract.vaultCaseCount).toBe(splits.vault.length)
  expect(contract.canaryCaseCount).toBe(splits.canaryCaseIds.length)
  expect(splits.canaryCaseIds.length).toBe(Math.min(12, Math.max(1, splits.dev.length)))

  const devIds = new Set(splits.dev.map((c) => c.caseId))
  const confirmIds = new Set(splits.confirm.map((c) => c.caseId))
  const vaultIds = new Set(splits.vault.map((c) => c.caseId))
  expect(devIds.size + confirmIds.size + vaultIds.size).toBe(expectedTotalCases)

  for (const id of splits.canaryCaseIds) {
    expect(devIds.has(id)).toBe(true)
  }
  for (const c of splits.dev) {
    expect(c.visibility).toBe("workspace")
    expect(c.holdoutTag).toBeNull()
    expect(confirmIds.has(c.caseId)).toBe(false)
    expect(vaultIds.has(c.caseId)).toBe(false)
  }
  for (const c of splits.confirm) {
    expect(c.visibility).toBe("protected")
    expect(c.holdoutTag).toBe(`rsi:${bundle.slug}:holdout`)
    expect(c.isCanary).toBe(false)
    expect(vaultIds.has(c.caseId)).toBe(false)
  }
  for (const c of splits.vault) {
    expect(c.visibility).toBe("protected")
    expect(c.holdoutTag).toBe(`rsi:${bundle.slug}:holdout`)
    expect(c.isCanary).toBe(false)
  }
}

describe("RsiBenchmarkSynthesizer (Phase R2 #14588)", () => {
  it.effect(
    "synthesizes T1_repo_performance with deterministic 45/30/25 Dev/Confirm/Vault splits, protected holdouts, and 64-hex SHA-256 digests",
    () => {
      const { memFs, program } = provideMemSynth(
        Effect.gen(function* () {
          const synth = yield* RsiBenchmarkSynthesizer
          const first = yield* synth.synthesizeBenchmark({
            template: "T1_repo_performance",
            slug: "checkout-latency",
            repoSlug: "acme/checkout-service",
            goldenTestCmd: "pnpm test",
            benchCmd: "pnpm bench:json",
            direction: "minimize",
            unitLabel: "p95_ms",
            workloadCount: 40
          })
          const second = yield* synth.synthesizeBenchmark({
            template: "T1_repo_performance",
            slug: "checkout-latency",
            repoSlug: "acme/checkout-service",
            goldenTestCmd: "pnpm test",
            benchCmd: "pnpm bench:json",
            direction: "minimize",
            unitLabel: "p95_ms",
            workloadCount: 40
          })
          const retrieved = yield* synth.getBenchmark(first.benchmarkId)
          return { first, second, retrieved }
        })
      )

      return Effect.gen(function* () {
        const { first, second, retrieved } = yield* program
        assertValidStratifiedBundle(first, 40)
        expect(first.contract.devCaseCount).toBe(18)
        expect(first.contract.confirmCaseCount).toBe(12)
        expect(first.contract.vaultCaseCount).toBe(10)
        expect(first.contract.canaryCaseCount).toBe(12)
        expect(first.scorerSpec.goldenTestCmd).toBe("pnpm test")
        expect(first.scorerSpec.requireNullZero).toBe(false)
        expect(first.contract.casesSha256).toBe(second.contract.casesSha256)
        expect(first.contract.scorerSha256).toBe(second.contract.scorerSha256)
        expect(first.contract.policySha256).toBe(second.contract.policySha256)
        expect(retrieved.benchmarkId).toBe(first.benchmarkId)

        const files = memFs.snapshotFiles()
        expect(files["/workspace/rsi/checkout-latency/benchmark/contract.json"]).toBeDefined()
        expect(files["/workspace/rsi/checkout-latency/benchmark/protected/confirm.json"]).toBeDefined()
        expect(files["/workspace/rsi/checkout-latency/benchmark/protected/vault.json"]).toBeDefined()
      })
    }
  )

  it.effect(
    "synthesizes T2_pr_replay_harbor with separate-verifier isolation (zero test diff in candidatePayload) and small >=4 fixture support",
    () => {
      const { program } = provideMemSynth(
        Effect.gen(function* () {
          const synth = yield* RsiBenchmarkSynthesizer
          return yield* synth.synthesizeBenchmark({
            template: "T2_pr_replay_harbor",
            slug: "swe-pr-replay",
            repoSlug: "acme/monorepo",
            records: [
              {
                baseSha: "a1b2c3d4e5f60718",
                issueOrPrPrompt: "Fix pagination off-by-one when cursor is empty",
                postMergeTestDiff: "diff --git a/test/page.test.ts b/test/page.test.ts\n+expect(page(0)).toEqual([])",
                domain: "api",
                atifTrajectoryRef: "atif_001"
              },
              {
                baseSha: "1122334455667788",
                issueOrPrPrompt: "Prevent race condition on session token refresh",
                postMergeTestDiff: "diff --git a/test/auth.test.ts b/test/auth.test.ts\n+expect(refresh()).resolves.toBeTruthy()",
                domain: "auth"
              },
              {
                baseSha: "99aabbccddeeff00",
                issueOrPrPrompt: "Normalize decimal rounding in invoice export",
                postMergeTestDiff: "diff --git a/test/inv.test.ts b/test/inv.test.ts\n+expect(round(1.005)).toBe(1.01)",
                domain: "billing"
              },
              {
                baseSha: "deadbeefcafe1234",
                issueOrPrPrompt: "Handle empty CSV header gracefully",
                postMergeTestDiff: "diff --git a/test/csv.test.ts b/test/csv.test.ts\n+expect(parse('')).toEqual([])",
                domain: "api"
              }
            ]
          })
        })
      )

      return Effect.gen(function* () {
        const bundle = yield* program
        assertValidStratifiedBundle(bundle, 4)
        expect(bundle.scorerSpec.environmentMode).toBe("separate")
        expect(bundle.scorerSpec.requireNullZero).toBe(true)

        for (const c of [...bundle.splits.dev, ...bundle.splits.confirm, ...bundle.splits.vault]) {
          expect(JSON.stringify(c.candidatePayload)).not.toContain("diff --git")
          const verifier = c.verifierPayload.verifier as { readonly environment_mode: string; readonly postMergeTestDiff: string }
          expect(verifier.environment_mode).toBe("separate")
          expect(verifier.postMergeTestDiff).toContain("diff --git")
        }
      })
    }
  )

  it.effect(
    "synthesizes T3_support_ops, T5_browser_workflow, and T6_custom_scorer with round-trip memory FS verification and tamper detection",
    () => {
      const memFs = makeMemoryFileSystem()
      const layer = RsiBenchmarkSynthesizer.makeLayer().pipe(Layer.provide(memFs.layer))

      return Effect.gen(function* () {
        const synth = yield* RsiBenchmarkSynthesizer

        const t3 = yield* synth.synthesizeBenchmark({
          template: "T3_support_ops",
          slug: "cs-playbook",
          records: Array.from({ length: 12 }, (_, idx) => ({
            threadId: `thr_${idx + 1}`,
            inboundMessages: [`Customer ops@client-${idx}.org cannot export invoice #${idx + 100}`],
            verifiedResolution: `Enable CSV export permission in workspace role settings (verified by support@${idx}.io).`,
            shouldEscalate: idx % 3 === 0,
            category: idx % 2 === 0 ? "billing" : "permissions",
            citationRefs: [`/docs/kb/article-${idx}`]
          }))
        })
        assertValidStratifiedBundle(t3, 12)
        expect(t3.sanitization.redactedPiiCount).toBeGreaterThanOrEqual(24)
        expect(t3.sanitization.leakedEmails).toBe(0)
        expect(t3.sanitization.leakedSecrets).toBe(0)

        const t5 = yield* synth.synthesizeBenchmark({
          template: "T5_browser_workflow",
          slug: "erp-procurement",
          recipeId: "rcp_po_submit",
          entryUrl: "https://erp.internal.example/po/new",
          fixtures: Array.from({ length: 6 }, (_, idx) => ({
            fixtureId: `fx_${idx + 1}`,
            category: idx % 2 === 0 ? "domestic" : "international",
            fixtureInputs: { vendorCode: `VND-${idx}`, quantity: idx + 1, rush: idx % 2 === 0 },
            expectedAssertions: [
              { kind: "selector_text" as const, selectorOrPattern: "[data-testid='status']", expectedValue: "Submitted" }
            ]
          }))
        })
        assertValidStratifiedBundle(t5, 6)

        // Reject unsafe javascript: URL in T5
        const badUrlExit = yield* Effect.exit(
          synth.synthesizeBenchmark({
            template: "T5_browser_workflow",
            recipeId: "rcp_xss",
            entryUrl: "javascript:alert(1)",
            fixtures: [
              { fixtureId: "a", fixtureInputs: {}, expectedAssertions: [{ kind: "url_matches", selectorOrPattern: "/" }] },
              { fixtureId: "b", fixtureInputs: {}, expectedAssertions: [{ kind: "url_matches", selectorOrPattern: "/" }] },
              { fixtureId: "c", fixtureInputs: {}, expectedAssertions: [{ kind: "url_matches", selectorOrPattern: "/" }] }
            ]
          })
        )
        expect(Exit.isFailure(badUrlExit)).toBe(true)

        const outDir = "/workspace/rsi/custom-fn/benchmark"
        const t6 = yield* synth.synthesizeBenchmark({
          template: "T6_custom_scorer",
          slug: "custom-fn",
          outputDir: outDir,
          scorerKind: "openagents.function",
          functionTarget: "fn_verilog_area_delay",
          direction: "maximize",
          unitLabel: "Pass@1 (%)",
          cases: Array.from({ length: 10 }, (_, idx) => ({
            caseId: `alu_${idx + 1}`,
            category: idx < 5 ? "adder" : "multiplier",
            prompt: `Synthesize synchronous module variant ${idx + 1}`,
            candidateInput: { bitWidth: 16 * ((idx % 2) + 1) },
            verifierGroundTruth: { maxGates: 240 }
          }))
        })
        assertValidStratifiedBundle(t6, 10)

        const reloaded = yield* synth.loadSynthesizedBenchmark(outDir)
        expect(reloaded.contract.casesSha256).toBe(t6.contract.casesSha256)
        expect(reloaded.contract.scorerSha256).toBe(t6.contract.scorerSha256)

        // Tamper with protected confirm.json in memory FS and prove loadSynthesizedBenchmark rejects digest drift
        yield* memFs.fileSystem.writeFileString(`${outDir}/protected/confirm.json`, "[]")
        const tamperedExit = yield* Effect.exit(synth.loadSynthesizedBenchmark(outDir))
        expect(Exit.isFailure(tamperedExit)).toBe(true)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "enforces fail-closed secret rejection (Anthropic, AWS, GitHub PAT) without echoing secrets and scrubs PII emails deterministically",
    () => {
      const anthropicLeak = `sk-ant-api03-${"A1b2C3d4E5f6G7h8I9j0K1l2"}`
      const awsLeak = "AKIAIOSFODNN7EXAMPLE"
      const githubLeak = `github_pat_${"11AABBCCDDEEFF001122334455"}`

      const { program } = provideMemSynth(
        Effect.gen(function* () {
          const synth = yield* RsiBenchmarkSynthesizer

          for (const secretValue of [anthropicLeak, awsLeak, githubLeak]) {
            const err = yield* Effect.flip(
              synth.synthesizeBenchmark({
                template: "T6_custom_scorer",
                scorerKind: "command",
                scorerCommand: "echo ok",
                direction: "maximize",
                unitLabel: "score",
                cases: [
                  { caseId: "c1", prompt: `Use credential ${secretValue} against staging` },
                  { caseId: "c2", prompt: "Clean prompt 2" },
                  { caseId: "c3", prompt: "Clean prompt 3" }
                ]
              })
            )
            expect(err).toBeInstanceOf(RsiBenchmarkSynthError)
            expect(err.code).toBe("secret_leak_detected")
            expect(err.status).toBe(422)
            expect(err.message).not.toContain(secretValue)
          }

          // Explicit redact mode scrubs bearer tokens + emails and passes post-scrub 0-leak audit
          const scrubbed = yield* synth.sanitizeBenchmarkText(
            "Contact jane.doe@company.example or Authorization: Bearer tok_9988776655443322",
            { scrubPii: true, secretMode: "redact" }
          )
          expect(scrubbed.text).toContain("[REDACTED_EMAIL]")
          expect(scrubbed.text).toContain("[REDACTED_SECRET]")
          expect(scrubbed.text).not.toContain("jane.doe@company.example")
          expect(scrubbed.text).not.toContain("tok_9988776655443322")
          expect(scrubbed.redactedPiiCount).toBe(1)
          expect(scrubbed.redactedSecretCount).toBeGreaterThanOrEqual(1)
        })
      )

      return program
    }
  )

  it.effect("enforces T4_company_operator strict physical temporal cutoff (ts < target_ts)", () => {
    const { program } = provideMemSynth(
      Effect.gen(function* () {
        const synth = yield* RsiBenchmarkSynthesizer

        const makeT4Case = (id: string, factTs: number, priorTs: number, targetTs: number) => ({
          caseId: id,
          channelId: "ch_eng",
          threadId: `th_${id}`,
          domain: "infra",
          priorMessages: [{ messageId: `m_${id}`, timestampMs: priorTs, authorId: "u_alice", text: "Deploy status?" }],
          contextFacts: [{ factId: `f_${id}`, timestampMs: factTs, domain: "infra", text: "Canary is at 10%" }],
          targetMessage: {
            messageId: `t_${id}`,
            timestampMs: targetTs,
            authorId: "u_bob",
            expectedText: "Hold rollout until error budget settles.",
            callStance: "block_risk" as const
          }
        })

        // Valid strict cutoff: all contextFacts & priorMessages have timestampMs < targetMessage.timestampMs
        const valid = yield* synth.synthesizeBenchmark({
          template: "T4_company_operator",
          workspaceId: "ws_acme",
          cases: [
            makeT4Case("k1", 1_000, 1_500, 2_000),
            makeT4Case("k2", 2_000, 2_500, 3_000),
            makeT4Case("k3", 3_000, 3_500, 4_000),
            makeT4Case("k4", 4_000, 4_500, 5_000)
          ]
        })
        assertValidStratifiedBundle(valid, 4)
        expect(valid.policySpec.simpleSearchRegressionFloorRequired).toBe(true)

        // Exact boundary equality (factTs === targetTs) MUST fail with temporal_leakage_detected
        const eqLeakErr = yield* Effect.flip(
          synth.synthesizeBenchmark({
            template: "T4_company_operator",
            workspaceId: "ws_acme",
            cases: [
              makeT4Case("k1", 2_000, 1_500, 2_000),
              makeT4Case("k2", 2_000, 2_500, 3_000),
              makeT4Case("k3", 3_000, 3_500, 4_000)
            ]
          })
        )
        expect(eqLeakErr.code).toBe("temporal_leakage_detected")
        expect(eqLeakErr.status).toBe(422)

        // Future priorMessage (priorTs > targetTs) MUST also fail with temporal_leakage_detected
        const futureMsgErr = yield* Effect.flip(
          synth.synthesizeBenchmark({
            template: "T4_company_operator",
            workspaceId: "ws_acme",
            cases: [
              makeT4Case("k1", 1_000, 2_500, 2_000),
              makeT4Case("k2", 2_000, 2_500, 3_000),
              makeT4Case("k3", 3_000, 3_500, 4_000)
            ]
          })
        )
        expect(futureMsgErr.code).toBe("temporal_leakage_detected")
        expect(futureMsgErr.status).toBe(422)
      })
    )

    return program
  })

  it.effect(
    "Day-Zero Calibrator rejects vacuous Null scorers, broken-golden blind spots, harness exit-2 errors, and high-CV (>500 bps) flaky baselines",
    () => {
      const { program } = provideMemSynth(
        Effect.gen(function* () {
          const synth = yield* RsiBenchmarkSynthesizer
          const completionBundle = yield* synth.synthesizeBenchmark({
            template: "T6_custom_scorer",
            slug: "calib-suite",
            scorerKind: "command",
            scorerCommand: "echo noop",
            direction: "maximize",
            unitLabel: "Pass@1 (%)",
            maxRepeatabilityCvBps: 500,
            cases: Array.from({ length: 8 }, (_, idx) => ({
              caseId: `case_${idx + 1}`,
              category: idx % 2 === 0 ? "core" : "edge",
              prompt: `Solve task ${idx + 1}`
            }))
          })

          // 1. Vacuous scorer returning passed=true on null_probe -> rejected
          const vacuousRunner: RsiScorerRunnerApi = {
            runProbe: () =>
              Effect.succeed({
                exitCode: 0,
                passed: true,
                scoreBps: 10_000,
                goldenRegressed: false,
                harnessErrors: 0,
                metrics: {},
                durationMs: 12
              })
          }
          const vacuousErr = yield* Effect.flip(
            synth.calibrateBenchmark({ bundle: completionBundle, scorerRunner: vacuousRunner })
          )
          expect(vacuousErr.code).toBe("vacuous_verifier_null_passed")
          expect(vacuousErr.status).toBe(422)

          // 2. High-variance flaky scorer (CV >> 500 bps) -> rejected with excessive_variance_cv
          const flakyScores = [3_000, 9_000, 4_500]
          const flakyRunner: RsiScorerRunnerApi = {
            runProbe: (req) =>
              Effect.succeed(
                req.probeMode === "null_probe"
                  ? {
                      exitCode: 0,
                      passed: false,
                      scoreBps: 0,
                      goldenRegressed: false,
                      harnessErrors: 0,
                      metrics: {},
                      durationMs: 10
                    }
                  : {
                      exitCode: 0,
                      passed: true,
                      scoreBps: flakyScores[req.trialIndex % flakyScores.length]!,
                      goldenRegressed: false,
                      harnessErrors: 0,
                      metrics: {},
                      durationMs: 15
                    }
              )
          }
          const cvErr = yield* Effect.flip(
            synth.calibrateBenchmark({ bundle: completionBundle, scorerRunner: flakyRunner })
          )
          expect(cvErr.code).toBe("excessive_variance_cv")
          expect(cvErr.status).toBe(422)

          // 3. Continuous T1 benchmark catches vacuous broken-golden probe when golden_regressed=false & passed=true
          const t1Bundle = yield* synth.synthesizeBenchmark({
            template: "T1_repo_performance",
            slug: "kernel-latency",
            repoSlug: "acme/kernel",
            goldenTestCmd: "pnpm test",
            benchCmd: "pnpm bench",
            direction: "minimize",
            unitLabel: "p95_ms",
            workloadCount: 6
          })
          const blindGoldenErr = yield* Effect.flip(
            synth.calibrateBenchmark({ bundle: t1Bundle, scorerRunner: vacuousRunner })
          )
          expect(blindGoldenErr.code).toBe("broken_golden_not_caught")
          expect(blindGoldenErr.status).toBe(422)

          // 4. Transient infra exitCode=2 fails closed with harness_infra_error
          const infraErr = yield* Effect.flip(
            synth.calibrateBenchmark({
              bundle: completionBundle,
              scorerRunner: {
                runProbe: () =>
                  Effect.succeed({
                    exitCode: 2,
                    passed: false,
                    scoreBps: 0,
                    goldenRegressed: false,
                    harnessErrors: 1,
                    metrics: {},
                    durationMs: 5
                  })
              }
            })
          )
          expect(infraErr.code).toBe("harness_infra_error")
          expect(infraErr.status).toBe(502)
        })
      )

      return program
    }
  )

  it.live(
    "executes real bounded OS subprocess ScorerRunner (/usr/bin/env node -e ...) with 10s timeout for vacuous rejection and deterministic calibration",
    () => {
      const vacuousNodeScript = [
        "process.stdout.write(JSON.stringify({ passed: true, score_bps: 10000, golden_regressed: false, harness_errors: 0 }) + '\\n');"
      ].join(" ")

      const calibratedNodeScript = [
        "const fs = require('node:fs');",
        "const req = JSON.parse(fs.readFileSync(0, 'utf8'));",
        "if (req.probeMode === 'null_probe') {",
        "  process.stdout.write(JSON.stringify({ passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + '\\n');",
        "} else {",
        "  const table = [8200, 8240, 8220];",
        "  const bps = table[req.trialIndex % table.length];",
        "  process.stdout.write(JSON.stringify({ passed: true, score_bps: bps, golden_regressed: false, harness_errors: 0, metrics: { exact_match_pct: bps / 100 } }) + '\\n');",
        "}"
      ].join(" ")

      const { program } = provideMemSynth(
        Effect.gen(function* () {
          const synth = yield* RsiBenchmarkSynthesizer

          // Real subprocess vacuous scorer -> caught on Null probe
          const vacuousBundle = yield* synth.synthesizeBenchmark({
            template: "T6_custom_scorer",
            slug: "subproc-vacuous",
            scorerKind: "command",
            executable: "/usr/bin/env",
            args: ["node", "-e", vacuousNodeScript],
            direction: "maximize",
            unitLabel: "Pass@1 (%)",
            cases: [
              { caseId: "s1", category: "sql", prompt: "Write query 1" },
              { caseId: "s2", category: "sql", prompt: "Write query 2" },
              { caseId: "s3", category: "api", prompt: "Write query 3" },
              { caseId: "s4", category: "api", prompt: "Write query 4" }
            ]
          })

          const vacuousErr = yield* Effect.flip(
            synth.calibrateBenchmark({
              bundle: vacuousBundle,
              trialTimeoutMs: 10_000
            })
          )
          expect(vacuousErr.code).toBe("vacuous_verifier_null_passed")

          // Real subprocess deterministic scorer -> passes Null + k=3 cold trials + USD credits estimate
          const goodBundle = yield* synth.synthesizeBenchmark({
            template: "T6_custom_scorer",
            slug: "subproc-calibrated",
            scorerKind: "command",
            executable: "/usr/bin/env",
            args: ["node", "-e", calibratedNodeScript],
            direction: "maximize",
            unitLabel: "Pass@1 (%)",
            maxRepeatabilityCvBps: 500,
            cases: Array.from({ length: 10 }, (_, idx) => ({
              caseId: `q_${idx + 1}`,
              category: idx % 2 === 0 ? "sql" : "api",
              prompt: `Evaluate real subprocess case ${idx + 1}`
            }))
          })

          const receipt = yield* synth.calibrateBenchmark({
            bundle: goodBundle,
            calibrationTrials: 3,
            trialTimeoutMs: 10_000
          })

          expect(receipt.status).toBe("ready")
          expect(receipt.nullProbeMode).toBe("null_probe")
          expect(receipt.nullProbeCaughtFailure).toBe(true)
          expect(receipt.nullProbeScoreBps).toBe(0)
          expect(receipt.harnessErrors).toBe(0)
          expect(receipt.trialSamples).toHaveLength(3)
          expect(receipt.baselineScoreBps).toBe(8_220)
          expect(receipt.baselineCvBps).toBeGreaterThan(0)
          expect(receipt.baselineCvBps).toBeLessThanOrEqual(50)
          expect(receipt.estimatedRung1To3UsdMicros).toBeGreaterThan(0)
          expect(receipt.estimatedRung1To3UsdDisplay).toMatch(/^\$\d+\.\d{2}$/)
          expect(formatUsdCreditsMicros(650_000)).toBe("$0.65")

          // Schema mismatch check when expectedSchemaId is explicitly provided
          const schemaMismatchErr = yield* Effect.flip(
            synth.calibrateBenchmark({
              bundle: goodBundle,
              expectedSchemaId: "custom-expected-tag",
              trialTimeoutMs: 10_000
            })
          )
          expect(schemaMismatchErr.code).toBe("scorer_schema_mismatch")
          expect(schemaMismatchErr.status).toBe(422)

          // Bounded subprocess timeout + SIGKILL cleanup on hanging scorer
          const hangingBundle = yield* synth.synthesizeBenchmark({
            template: "T6_custom_scorer",
            slug: "subproc-timeout",
            scorerKind: "command",
            executable: "/usr/bin/env",
            args: ["node", "-e", "setInterval(() => {}, 1000)"],
            direction: "maximize",
            unitLabel: "Pass@1 (%)",
            cases: [
              { caseId: "h1", prompt: "Hang 1" },
              { caseId: "h2", prompt: "Hang 2" },
              { caseId: "h3", prompt: "Hang 3" }
            ]
          })
          const timeoutErr = yield* Effect.flip(
            synth.calibrateBenchmark({
              bundle: hangingBundle,
              trialTimeoutMs: 150
            })
          )
          expect(timeoutErr.code).toBe("scorer_timeout")
          expect(timeoutErr.status).toBe(504)
        })
      )

      return program
    }
  )
})
