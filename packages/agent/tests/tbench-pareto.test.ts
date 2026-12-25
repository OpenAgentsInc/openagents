// Firm reason: 6 (Approved packages/agent Vitest suite — verifies Terminal-Bench cached-token cost accounting, live catalog pricing parsing, local GPU hourly amortization, Pareto dominance, Wilson 95% CIs, paired McNemar neighbor significance, and Markdown/SVG renderers).
import { describe, expect, it } from "vitest"
import {
  buildExperimentLedgerV2Entry,
  computeTBenchParetoFrontier,
  computeTBenchTrialCost,
  computeWilsonCI95,
  parseOpenAgentsModelCatalogPricing,
  renderTBenchParetoMarkdown,
  renderTBenchParetoSvg,
  resolveTBenchModelPricing,
  summarizeTBenchBatchRecords,
  type TBenchTrialExecutionRecord
} from "../src/tbench/index.ts"

describe("Terminal-Bench cached-token cost accounting & Pareto frontier", () => {
  it("parses live OpenAgents Cloud /v1/models pricing and computes cached vs uncached trial cost", () => {
    const liveMap = parseOpenAgentsModelCatalogPricing({
      data: [
        {
          id: "openagents/pq4a",
          aliases: ["pq4a-cloud"],
          pricing: {
            input_per_million: "0.021600",
            cache_read_input_per_million: "0.001080",
            output_per_million: "0.129600"
          }
        },
        {
          id: "google/gemini-4-neon",
          aliases: ["openagents/neon"],
          pricing: {
            input_per_million: "1.350000",
            cache_read_input_per_million: "0.067500",
            output_per_million: "6.750000"
          }
        },
        {
          id: "deepseek-v4.1-flash",
          cost: {
            text: {
              input: { price: 0.12, cache: { read: 0.0024 } },
              output: { price: 0.48 }
            }
          }
        }
      ]
    })

    const dsRates = resolveTBenchModelPricing({
      model: "deepseek-v4.1-flash",
      provider: "opencode",
      liveCatalogPricing: liveMap
    })
    expect(dsRates.source).toBe("live-catalog")
    expect(dsRates.inputPerMillionUsd).toBeCloseTo(0.12, 6)
    expect(dsRates.cachedInputPerMillionUsd).toBeCloseTo(0.0024, 6)
    expect(dsRates.outputPerMillionUsd).toBeCloseTo(0.48, 6)

    const rates = resolveTBenchModelPricing({
      model: "openagents/pq4a",
      provider: "openagents",
      liveCatalogPricing: liveMap
    })
    expect(rates.source).toBe("live-catalog")
    expect(rates.inputPerMillionUsd).toBeCloseTo(0.0216, 6)
    expect(rates.cachedInputPerMillionUsd).toBeCloseTo(0.00108, 6)
    expect(rates.outputPerMillionUsd).toBeCloseTo(0.1296, 6)

    // 1,000,000 prompt tokens with 800,000 cached + 100,000 output tokens
    const breakdown = computeTBenchTrialCost({
      promptTokens: 1_000_000,
      cachedPromptTokens: 800_000,
      decodeTokens: 100_000,
      tAgentSec: 60,
      rates
    })
    expect(breakdown.uncachedPromptTokens).toBe(200_000)
    expect(breakdown.cachedPromptTokens).toBe(800_000)
    // 0.2 * 0.0216 + 0.8 * 0.00108 + 0.1 * 0.1296 = 0.00432 + 0.000864 + 0.01296 = 0.018144
    expect(breakdown.apiCostUsd).toBeCloseTo(0.018144, 6)
    expect(breakdown.computeCostUsd).toBe(0)
    expect(breakdown.totalCostUsd).toBeCloseTo(0.018144, 6)

    // Third-party frontier models MUST ALWAYS use published vendor GA list rates,
    // never discounted OpenAgents `/api/v1/models` catalog rates.
    const neonWithLiveCatalog = resolveTBenchModelPricing({
      model: "google/gemini-4-neon",
      provider: "openagents",
      liveCatalogPricing: liveMap
    })
    expect(neonWithLiveCatalog.source).toBe("builtin-table")
    expect(neonWithLiveCatalog.inputPerMillionUsd).toBeCloseTo(3.0, 6)
    expect(neonWithLiveCatalog.cachedInputPerMillionUsd).toBeCloseTo(0.15, 6)
    expect(neonWithLiveCatalog.outputPerMillionUsd).toBeCloseTo(15.0, 6)
  })

  it("supports amortized local GPU hourly pricing without inflating API cost", () => {
    const rates = resolveTBenchModelPricing({
      model: "qwen4-35b-a3b",
      provider: "psionic-pq4a",
      overrides: { gpuHourlyUsd: 1.8 }
    })
    expect(rates.source).toBe("gpu-hourly")
    expect(rates.inputPerMillionUsd).toBe(0)

    const breakdown = computeTBenchTrialCost({
      promptTokens: 500_000,
      cachedPromptTokens: 400_000,
      decodeTokens: 10_000,
      tAgentSec: 180, // 0.05 hr -> $0.09
      rates
    })
    expect(breakdown.apiCostUsd).toBe(0)
    expect(breakdown.computeCostUsd).toBeCloseTo(0.09, 6)
    expect(breakdown.totalCostUsd).toBeCloseTo(0.09, 6)

    const heliumRates = resolveTBenchModelPricing({
      model: "gemini-helium-high",
      provider: "agy-cli"
    })
    expect(heliumRates.source).toBe("builtin-table")
    expect(heliumRates.inputPerMillionUsd).toBeCloseTo(1.5, 6)
    expect(heliumRates.cachedInputPerMillionUsd).toBeCloseTo(0.075, 6)
    expect(heliumRates.outputPerMillionUsd).toBeCloseTo(7.5, 6)

    const neonRates = resolveTBenchModelPricing({
      model: "google/gemini-4-neon",
      provider: "agy-cli"
    })
    expect(neonRates.inputPerMillionUsd).toBeCloseTo(3.0, 6)
    expect(neonRates.cachedInputPerMillionUsd).toBeCloseTo(0.15, 6)
    expect(neonRates.outputPerMillionUsd).toBeCloseTo(15.0, 6)

    const carbonRates = resolveTBenchModelPricing({
      model: "google/gemini-4-carbon",
      provider: "agy-cli"
    })
    expect(carbonRates.inputPerMillionUsd).toBeCloseTo(4.0, 6)
    expect(carbonRates.cachedInputPerMillionUsd).toBeCloseTo(0.2, 6)
    expect(carbonRates.outputPerMillionUsd).toBeCloseTo(20.0, 6)

    const sonnet56Rates = resolveTBenchModelPricing({
      model: "anthropic/claude-sonnet-5.6",
      provider: "claude-cli-vercel-ai-gateway"
    })
    expect(sonnet56Rates.inputPerMillionUsd).toBeCloseTo(2.0, 6)
    expect(sonnet56Rates.cachedInputPerMillionUsd).toBeCloseTo(0.1, 6)
    expect(sonnet56Rates.cacheWritePerMillionUsd).toBeCloseTo(2.5, 6)
    expect(sonnet56Rates.outputPerMillionUsd).toBeCloseTo(10.0, 6)

    const sonnet56Breakdown = computeTBenchTrialCost({
      promptTokens: 1_730_388,
      cachedPromptTokens: 1_540_922,
      cacheWritePromptTokens: 189_336,
      decodeTokens: 43_965,
      tAgentSec: 704.1,
      rates: sonnet56Rates
    })
    expect(sonnet56Breakdown.apiCostUsd).toBeCloseTo(1.067342, 5)

    const astra63Rates = resolveTBenchModelPricing({
      model: "openai/gpt-6.3-astra",
      provider: "codex-cli"
    })
    expect(astra63Rates.source).toBe("builtin-table")
    expect(astra63Rates.inputPerMillionUsd).toBeCloseTo(8.0, 6)
    expect(astra63Rates.cachedInputPerMillionUsd).toBeCloseTo(0.4, 6)
    expect(astra63Rates.cacheWritePerMillionUsd).toBeCloseTo(10.0, 6)
    expect(astra63Rates.outputPerMillionUsd).toBeCloseTo(40.0, 6)

    const sol62Rates = resolveTBenchModelPricing({
      model: "openai/gpt-6.2-sol",
      provider: "codex-cli"
    })
    expect(sol62Rates.source).toBe("builtin-table")
    expect(sol62Rates.inputPerMillionUsd).toBeCloseTo(2.0, 6)
    expect(sol62Rates.cachedInputPerMillionUsd).toBeCloseTo(0.1, 6)
    expect(sol62Rates.cacheWritePerMillionUsd).toBeCloseTo(2.5, 6)
    expect(sol62Rates.outputPerMillionUsd).toBeCloseTo(10.0, 6)

    const terra61Rates = resolveTBenchModelPricing({
      model: "gpt-6.1-terra",
      provider: "codex-cli"
    })
    expect(terra61Rates.inputPerMillionUsd).toBeCloseTo(1.0, 6)
    expect(terra61Rates.cachedInputPerMillionUsd).toBeCloseTo(0.05, 6)
    expect(terra61Rates.cacheWritePerMillionUsd).toBeCloseTo(1.25, 6)
    expect(terra61Rates.outputPerMillionUsd).toBeCloseTo(5.0, 6)

    const luna6Rates = resolveTBenchModelPricing({
      model: "gpt-6-luna",
      provider: "codex-cli"
    })
    expect(luna6Rates.inputPerMillionUsd).toBeCloseTo(0.1, 6)
    expect(luna6Rates.cachedInputPerMillionUsd).toBeCloseTo(0.01, 6)
    expect(luna6Rates.cacheWritePerMillionUsd).toBeCloseTo(0.125, 6)
    expect(luna6Rates.outputPerMillionUsd).toBeCloseTo(0.5, 6)

    const haiku55Rates = resolveTBenchModelPricing({
      model: "anthropic/claude-haiku-5.5",
      provider: "claude-cli"
    })
    expect(haiku55Rates.inputPerMillionUsd).toBeCloseTo(0.1, 6)
    expect(haiku55Rates.cachedInputPerMillionUsd).toBeCloseTo(0.01, 6)
    expect(haiku55Rates.cacheWritePerMillionUsd).toBeCloseTo(0.125, 6)
    expect(haiku55Rates.outputPerMillionUsd).toBeCloseTo(0.5, 6)
  })

  it("propagates cached tokens, cache hit rate, and per-task cost into batch summary and ledger v2", () => {
    const records: ReadonlyArray<TBenchTrialExecutionRecord> = [
      {
        trialId: "t1__r1",
        taskSlug: "t1",
        category: "Software",
        replicate: 1,
        arm: "single",
        status: "passed",
        reward: 1,
        passed: true,
        turns: 8,
        promptTokens: 100_000,
        cachedPromptTokens: 80_000,
        uncachedPromptTokens: 20_000,
        decodeTokens: 5_000,
        tAgentSec: 25,
        tSetupSec: 1.2,
        verifierDurationSec: 2.0,
        costUsd: 0.02,
        apiCostUsd: 0.02,
        computeCostUsd: 0,
        snapshotBInvalidations: 0,
        workerId: "local-host",
        inferenceReplicaId: "openagents-cloud-0"
      },
      {
        trialId: "t2__r1",
        taskSlug: "t2",
        category: "Operations",
        replicate: 1,
        arm: "single",
        status: "failed",
        reward: 0,
        passed: false,
        turns: 12,
        promptTokens: 200_000,
        cachedPromptTokens: 160_000,
        uncachedPromptTokens: 40_000,
        decodeTokens: 10_000,
        tAgentSec: 45,
        tSetupSec: 1.4,
        verifierDurationSec: 2.0,
        costUsd: 0.04,
        apiCostUsd: 0.04,
        computeCostUsd: 0,
        snapshotBInvalidations: 0,
        workerId: "local-host",
        inferenceReplicaId: "openagents-cloud-0"
      }
    ]

    const summary = summarizeTBenchBatchRecords({
      expId: "exp-pareto-unit",
      mode: "eval",
      split: "tb2_anchor12_dev",
      blindMode: false,
      model: "openagents/psionic-deepseek-v41-1214",
      effort: "low",
      provider: "openagents",
      kTrials: 1,
      totalTasksPlanned: 2,
      records
    })

    expect(summary.totalPromptTokens).toBe(300_000)
    expect(summary.totalCachedPromptTokens).toBe(240_000)
    expect(summary.totalUncachedPromptTokens).toBe(60_000)
    expect(summary.cacheHitRate).toBeCloseTo(0.8, 6)
    expect(summary.totalCostUsd).toBeCloseTo(0.06, 6)
    expect(summary.meanCostPerTaskUsd).toBeCloseTo(0.03, 6)
    // Pass@1 = 0.5 -> costPerSolvedTask = 0.03 / 0.5 = 0.06
    expect(summary.costPerSolvedTaskUsd).toBeCloseTo(0.06, 6)

    const ledgerRow = buildExperimentLedgerV2Entry({
      summary,
      agentId: "unit-test",
      hardwareTier: "darwin-arm64",
      championCommit: "abc1234",
      candidateCommit: "abc1234",
      tbGitCommit: "deadbeef",
      failureClassTargeted: "PARETO",
      targetLayer: "L1-L5",
      hypothesis: "unit test",
      changedSurface: "evals/terminal-bench/run-psionic-code-tb41.mjs",
      holdoutVerdict: "recorded",
      committedOrRolledBack: "committed"
    })

    expect(ledgerRow["model"]).toBe("openagents/psionic-deepseek-v41-1214")
    expect(ledgerRow["effort"]).toBe("low")
    expect(ledgerRow["cachedPromptTokens"]).toBe(240_000)
    expect(ledgerRow["costPerTaskUsd"]).toBeCloseTo(0.03, 6)
    expect(ledgerRow["costPerSolvedTaskUsd"]).toBeCloseTo(0.06, 6)
  })

  it("identifies exact Pareto frontier, dominated configs, Wilson 95% CIs, and paired McNemar neighbor significance", () => {
    const ciZero = computeWilsonCI95(0, 12)
    expect(ciZero.low).toBe(0)
    expect(ciZero.high).toBeGreaterThan(0.2)
    expect(ciZero.high).toBeLessThan(0.3)

    const report = computeTBenchParetoFrontier(
      [
        {
          id: "cheap-low",
          model: "openagents/pq4a",
          effort: "low",
          suiteSplit: "tb2_anchor12_dev",
          activeTasks: 8,
          kTrials: 1,
          passAt1: 0.25,
          costPerTaskUsd: 0.005,
          meanTAgentSec: 22,
          meanTurns: 6,
          promptTokens: 200_000,
          cachedPromptTokens: 150_000,
          decodeTokens: 8_000,
          perTaskOutcomes: { a: true, b: true, c: false, d: false, e: false, f: false, g: false, h: false }
        },
        {
          id: "dominated-mid",
          model: "google/gemini-helium",
          effort: "low",
          suiteSplit: "tb2_anchor12_dev",
          activeTasks: 8,
          kTrials: 1,
          passAt1: 0.25, // same pass rate as cheap-low, 10x more expensive -> dominated!
          costPerTaskUsd: 0.05,
          meanTAgentSec: 30,
          meanTurns: 7,
          promptTokens: 180_000,
          cachedPromptTokens: 120_000,
          decodeTokens: 6_000
        },
        {
          id: "sweet-spot",
          model: "openagents/psionic-deepseek-v41-1214",
          effort: "medium",
          suiteSplit: "tb2_anchor12_dev",
          activeTasks: 8,
          kTrials: 1,
          passAt1: 0.875,
          costPerTaskUsd: 0.02,
          meanTAgentSec: 35,
          meanTurns: 9,
          promptTokens: 320_000,
          cachedPromptTokens: 256_000,
          decodeTokens: 14_000,
          perTaskOutcomes: { a: true, b: true, c: true, d: true, e: true, f: true, g: true, h: false }
        },
        {
          id: "expensive-peak",
          model: "google/gemini-4-neon",
          effort: "high",
          suiteSplit: "tb2_anchor12_dev",
          activeTasks: 8,
          kTrials: 1,
          passAt1: 1.0,
          costPerTaskUsd: 0.4,
          meanTAgentSec: 48,
          meanTurns: 10,
          promptTokens: 250_000,
          cachedPromptTokens: 200_000,
          decodeTokens: 18_000,
          perTaskOutcomes: { a: true, b: true, c: true, d: true, e: true, f: true, g: true, h: true }
        },
        {
          id: "other-split-ignored",
          model: "openagents/pq4a",
          suiteSplit: "tb41_dev",
          activeTasks: 23,
          kTrials: 1,
          passAt1: 0.9,
          costPerTaskUsd: 0.001,
          meanTAgentSec: 10,
          meanTurns: 4,
          promptTokens: 50_000,
          decodeTokens: 2_000
        }
      ],
      { split: "tb2_anchor12_dev" }
    )

    expect(report.totalPoints).toBe(4)
    expect(report.frontier.map((p) => p.id)).toEqual(["cheap-low", "sweet-spot", "expensive-peak"])
    expect(report.dominated.map((p) => p.id)).toEqual(["dominated-mid"])
    expect(report.dominated[0]?.dominatedById).toBe("sweet-spot")

    // Step 1 (cheap-low -> sweet-spot): 5 rescues, 0 regressions -> p = 1/32 = 0.03125 < 0.05 (resolved!)
    expect(report.neighborSteps).toHaveLength(2)
    expect(report.neighborSteps[0]?.discordantRescues).toBe(5)
    expect(report.neighborSteps[0]?.discordantRegressions).toBe(0)
    expect(report.neighborSteps[0]?.mcnemarOneSidedPValue).toBeCloseTo(0.03125, 5)
    expect(report.neighborSteps[0]?.statisticallyResolved).toBe(true)

    // Step 2 (sweet-spot -> expensive-peak): 1 rescue, 0 regressions -> p = 0.5 (unresolved!)
    expect(report.neighborSteps[1]?.discordantRescues).toBe(1)
    expect(report.neighborSteps[1]?.mcnemarOneSidedPValue).toBeCloseTo(0.5, 5)
    expect(report.neighborSteps[1]?.statisticallyResolved).toBe(false)

    const md = renderTBenchParetoMarkdown(report)
    expect(md).toContain("Frontier #1")
    expect(md).toContain("Adjacent Frontier Step Analysis")
    expect(md).toContain("Dominated Configurations")

    const svg = renderTBenchParetoSvg(report)
    expect(svg).toContain("<svg")
    expect(svg).toContain("<polyline")
    expect(svg).toContain("#34d399")
  })
})
