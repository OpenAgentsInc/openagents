/**
 * Layer 1 — Client-Side Per-Model USD Cost Ledger for Psionic Code.
 *
 * Tracks per-model input, cached input, and output tokens and estimates USD spend
 * using built-in pricing tables for OpenAgents Cloud, Anthropic, OpenAI, Gemini,
 * and $0.00 local models. Always reports USD credits only.
 */

import { cloudCapabilities } from "#capabilities/cloud"

export interface ModelPricingRates {
  /** USD per 1,000,000 uncached input tokens. */
  readonly inputPerMillionUsd: number
  /** USD per 1,000,000 cached input tokens. */
  readonly cachedInputPerMillionUsd: number
  /** USD per 1,000,000 output tokens. */
  readonly outputPerMillionUsd: number
}

interface PricingRule {
  readonly match: (normalizedModel: string, normalizedProvider: string) => boolean
  readonly rates: ModelPricingRates
}

const ZERO_RATES: ModelPricingRates = Object.freeze({
  inputPerMillionUsd: 0,
  cachedInputPerMillionUsd: 0,
  outputPerMillionUsd: 0
})

const LOCAL_PROVIDERS = new Set([
  "local",
  "psionic",
  "psionic-local",
  "psionic-pq4a",
  "psionic-nemochonk",
  "psionic-glimmer",
  "psionic-qwen4",
  "psionic-inkling",
  "psionic-ergo",
  "psionic-serve",
  "psionic-pylon",
  "ollama",
  "lmstudio",
  "llama.cpp",
  "vllm-local"
])

export function isLocalPricingProvider(provider: string): boolean {
  const normalized = provider.trim().toLowerCase()
  return LOCAL_PROVIDERS.has(normalized) || normalized.startsWith("psionic-")
}

const BUILTIN_PRICING_RULES: ReadonlyArray<PricingRule> = [
  // Local / zero-cost models
  {
    match: (m, p) =>
      isLocalPricingProvider(p) ||
      m.startsWith("local/") ||
      m.startsWith("ollama/") ||
      m.startsWith("psionic/") ||
      m === "pq4a",
    rates: ZERO_RATES
  },

  // Google AI Studio / OpenAgents Cloud Standard Paid Tier (USD per 1M tokens)
  {
    match: (m) =>
      m === "google/gemini-helium" ||
      m === "gemini-helium" ||
      m === "openagents/helium" ||
      m === "helium" ||
      m.includes("gemini-helium"),
    rates: { inputPerMillionUsd: 1.5, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 7.5 }
  },
  {
    match: (m) =>
      m === "google/gemini-4-neon" ||
      m === "gemini-4-neon" ||
      m === "gemini-neon" ||
      m === "openagents/neon" ||
      m === "neon" ||
      m.includes("neon-high"),
    rates: { inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 15.0 }
  },
  {
    match: (m) =>
      m === "google/gemini-4-carbon" ||
      m === "gemini-4-carbon" ||
      m === "gemini-carbon" ||
      m === "openagents/carbon" ||
      m === "carbon",
    rates: { inputPerMillionUsd: 4.0, cachedInputPerMillionUsd: 0.2, outputPerMillionUsd: 20.0 }
  },
  {
    match: (m) => m === "openagents/pq4a" || m.startsWith("openagents/"),
    rates: { inputPerMillionUsd: 0.2, cachedInputPerMillionUsd: 0.05, outputPerMillionUsd: 0.8 }
  },

  // Anthropic
  {
    match: (m) => m.includes("claude-opus-4") || m.includes("claude-4-opus"),
    rates: { inputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 1.5, outputPerMillionUsd: 75.0 }
  },
  {
    match: (m) =>
      m.includes("claude-sonnet-4") ||
      m.includes("claude-3-7-sonnet") ||
      m.includes("claude-3-5-sonnet") ||
      m.includes("claude-sonnet"),
    rates: { inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.3, outputPerMillionUsd: 15.0 }
  },
  {
    match: (m) =>
      m.includes("claude-haiku-4") ||
      m.includes("claude-3-5-haiku") ||
      m.includes("claude-haiku"),
    rates: { inputPerMillionUsd: 0.8, cachedInputPerMillionUsd: 0.08, outputPerMillionUsd: 4.0 }
  },

  // OpenAI
  {
    match: (m) => m.includes("gpt-5-mini") || m.includes("gpt-4.1-mini") || m.includes("gpt-4o-mini"),
    rates: { inputPerMillionUsd: 0.15, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 0.6 }
  },
  {
    match: (m) => m.includes("gpt-5") || m.includes("gpt-4.1") || m.includes("gpt-4o"),
    rates: { inputPerMillionUsd: 2.5, cachedInputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 }
  },
  {
    match: (m) => m.includes("o4-mini") || m.includes("o3-mini"),
    rates: { inputPerMillionUsd: 1.1, cachedInputPerMillionUsd: 0.55, outputPerMillionUsd: 4.4 }
  },
  {
    match: (m) => m === "o3" || m.startsWith("o3-") || m === "o1" || m.startsWith("o1-"),
    rates: { inputPerMillionUsd: 10.0, cachedInputPerMillionUsd: 2.5, outputPerMillionUsd: 40.0 }
  },

  // Gemini
  {
    match: (m) => m.includes("gemini") && m.includes("flash"),
    rates: { inputPerMillionUsd: 0.3, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 2.5 }
  },
  {
    match: (m) => m.includes("gemini"),
    rates: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.3125, outputPerMillionUsd: 10.0 }
  }
]

const DEFAULT_CLOUD_RATES: ModelPricingRates = Object.freeze({
  inputPerMillionUsd: 1.0,
  cachedInputPerMillionUsd: 0.25,
  outputPerMillionUsd: 4.0
})

export function resolveModelPricing(model: string, provider = ""): ModelPricingRates {
  const normModel = model.trim().toLowerCase()
  const normProvider = provider.trim().toLowerCase()
  for (const rule of BUILTIN_PRICING_RULES) {
    if (rule.match(normModel, normProvider)) {
      return rule.rates
    }
  }
  return DEFAULT_CLOUD_RATES
}

export function formatUsd(amountUsd: number): string {
  const safe = Number.isFinite(amountUsd) ? Math.max(0, amountUsd) : 0
  if (safe === 0) return "$0.00"
  if (safe < 0.01) return `$${safe.toFixed(4)}`
  if (safe < 1) return `$${safe.toFixed(4)}`
  return `$${safe.toFixed(2)}`
}

export function computeUsageCostUsd(input: {
  readonly inputTokens: number
  readonly cachedInputTokens?: number | undefined
  readonly outputTokens: number
  readonly rates: ModelPricingRates
}): number {
  const totalInput = Math.max(0, input.inputTokens)
  const cached = Math.min(totalInput, Math.max(0, input.cachedInputTokens ?? 0))
  const uncached = Math.max(0, totalInput - cached)
  const output = Math.max(0, input.outputTokens)

  return (
    (uncached * input.rates.inputPerMillionUsd +
      cached * input.rates.cachedInputPerMillionUsd +
      output * input.rates.outputPerMillionUsd) /
    1_000_000
  )
}

export interface RecordModelUsageInput {
  readonly model: string
  readonly provider?: string | undefined
  readonly inputTokens: number
  readonly cachedInputTokens?: number | undefined
  readonly outputTokens: number
  readonly pricingOverride?: ModelPricingRates | undefined
}

export interface ModelCostEntry {
  readonly model: string
  readonly provider: string
  readonly turns: number
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly estimatedUsd: number
  readonly formattedUsd: string
}

export interface CostLedgerSnapshot {
  readonly totalTurns: number
  readonly totalInputTokens: number
  readonly totalCachedInputTokens: number
  readonly totalOutputTokens: number
  readonly totalEstimatedUsd: number
  readonly formattedTotalUsd: string
  readonly byModel: ReadonlyArray<ModelCostEntry>
}

interface MutableModelCostRecord {
  model: string
  provider: string
  turns: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  estimatedUsd: number
}

export class CostLedger {
  private readonly records = new Map<string, MutableModelCostRecord>()
  private readonly customRates = new Map<string, ModelPricingRates>()

  setModelPricing(model: string, rates: ModelPricingRates): void {
    this.customRates.set(model.trim().toLowerCase(), rates)
  }

  recordUsage(input: RecordModelUsageInput): ModelCostEntry {
    const model = input.model.trim() || "unknown"
    const provider = (input.provider ?? "unknown").trim() || "unknown"
    const key = `${provider.toLowerCase()}::${model.toLowerCase()}`

    const rates =
      input.pricingOverride ??
      this.customRates.get(model.toLowerCase()) ??
      resolveModelPricing(model, provider)

    const inTok = Math.max(0, Math.round(input.inputTokens))
    const cachedTok = Math.min(inTok, Math.max(0, Math.round(input.cachedInputTokens ?? 0)))
    const outTok = Math.max(0, Math.round(input.outputTokens))
    const deltaUsd = computeUsageCostUsd({
      inputTokens: inTok,
      cachedInputTokens: cachedTok,
      outputTokens: outTok,
      rates
    })

    let rec = this.records.get(key)
    if (!rec) {
      rec = {
        model,
        provider,
        turns: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        estimatedUsd: 0
      }
      this.records.set(key, rec)
    }
    rec.turns += 1
    rec.inputTokens += inTok
    rec.cachedInputTokens += cachedTok
    rec.outputTokens += outTok
    rec.estimatedUsd += deltaUsd

    return this.toReadonlyEntry(rec)
  }

  getModelEntry(model: string, provider?: string): ModelCostEntry | undefined {
    const normModel = model.trim().toLowerCase()
    if (provider) {
      const rec = this.records.get(`${provider.trim().toLowerCase()}::${normModel}`)
      return rec ? this.toReadonlyEntry(rec) : undefined
    }
    for (const rec of this.records.values()) {
      if (rec.model.toLowerCase() === normModel) {
        return this.toReadonlyEntry(rec)
      }
    }
    return undefined
  }

  getTotalEstimatedUsd(): number {
    let total = 0
    for (const rec of this.records.values()) {
      total += rec.estimatedUsd
    }
    return total
  }

  getSnapshot(): CostLedgerSnapshot {
    let totalTurns = 0
    let totalInputTokens = 0
    let totalCachedInputTokens = 0
    let totalOutputTokens = 0
    let totalEstimatedUsd = 0
    const byModel: Array<ModelCostEntry> = []

    for (const rec of this.records.values()) {
      totalTurns += rec.turns
      totalInputTokens += rec.inputTokens
      totalCachedInputTokens += rec.cachedInputTokens
      totalOutputTokens += rec.outputTokens
      totalEstimatedUsd += rec.estimatedUsd
      byModel.push(this.toReadonlyEntry(rec))
    }

    byModel.sort((a, b) => b.estimatedUsd - a.estimatedUsd || a.model.localeCompare(b.model))

    return {
      totalTurns,
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens,
      totalEstimatedUsd,
      formattedTotalUsd: formatUsd(totalEstimatedUsd),
      byModel
    }
  }

  formatSummary(): string {
    const snap = this.getSnapshot()
    if (!cloudCapabilities.cloudEnabled) {
      if (snap.byModel.length === 0) {
        return "Local Psionic usage: no model usage recorded yet"
      }
      const lines: Array<string> = [
        `Local Psionic usage: ${snap.totalInputTokens.toLocaleString("en-US")} in / ${snap.totalOutputTokens.toLocaleString("en-US")} out (${snap.totalTurns} turns)`
      ]
      for (const entry of snap.byModel) {
        const cachedNote =
          entry.cachedInputTokens > 0
            ? ` (${entry.cachedInputTokens.toLocaleString("en-US")} cached)`
            : ""
        lines.push(
          `  • ${entry.model} [${entry.provider}]: ${entry.inputTokens.toLocaleString("en-US")} in${cachedNote} / ${entry.outputTokens.toLocaleString("en-US")} out · local`
        )
      }
      return lines.join("\n")
    }
    if (snap.byModel.length === 0) {
      return `Estimated USD:   ${snap.formattedTotalUsd} (no model usage recorded yet)`
    }
    const lines: Array<string> = [`Estimated USD:   ${snap.formattedTotalUsd}`]
    for (const entry of snap.byModel) {
      const cachedNote =
        entry.cachedInputTokens > 0
          ? ` (${entry.cachedInputTokens.toLocaleString("en-US")} cached)`
          : ""
      lines.push(
        `  • ${entry.model} [${entry.provider}]: ${entry.inputTokens.toLocaleString("en-US")} in${cachedNote} / ${entry.outputTokens.toLocaleString("en-US")} out · ${entry.formattedUsd}`
      )
    }
    return lines.join("\n")
  }

  reset(): void {
    this.records.clear()
  }

  private toReadonlyEntry(rec: MutableModelCostRecord): ModelCostEntry {
    return {
      model: rec.model,
      provider: rec.provider,
      turns: rec.turns,
      inputTokens: rec.inputTokens,
      cachedInputTokens: rec.cachedInputTokens,
      uncachedInputTokens: Math.max(0, rec.inputTokens - rec.cachedInputTokens),
      outputTokens: rec.outputTokens,
      estimatedUsd: rec.estimatedUsd,
      formattedUsd: formatUsd(rec.estimatedUsd)
    }
  }
}

export interface LiveSubagentUsageTotals {
  readonly model: string
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly listCostUsd: number
}

export function createLiveSubagentUsageMeter(input: {
  readonly model: string
  readonly rates: ModelPricingRates
  readonly getExportStats?:
    | (() =>
        | {
            readonly totalInputTokens?: number | undefined
            readonly totalOutputTokens?: number | undefined
          }
        | undefined)
    | undefined
  readonly getCachedInputTokens?: (() => number | undefined) | undefined
}) {
  const hasLiveSessionExportStats = typeof input.getExportStats === "function"
  let totalInputTokens = 0
  let totalCachedInputTokens = 0
  let totalOutputTokens = 0
  let estimatedUsd = 0

  const recompute = (): void => {
    estimatedUsd = computeUsageCostUsd({
      inputTokens: totalInputTokens,
      cachedInputTokens: totalCachedInputTokens,
      outputTokens: totalOutputTokens,
      rates: input.rates
    })
  }

  const sync = (): void => {
    if (!hasLiveSessionExportStats) return
    const stats = input.getExportStats?.()
    if (stats) {
      totalInputTokens = Math.max(totalInputTokens, Math.max(0, Math.floor(stats.totalInputTokens ?? 0)))
      totalOutputTokens = Math.max(totalOutputTokens, Math.max(0, Math.floor(stats.totalOutputTokens ?? 0)))
    }
    const cached = input.getCachedInputTokens?.()
    if (typeof cached === "number" && Number.isFinite(cached)) {
      totalCachedInputTokens = Math.max(totalCachedInputTokens, Math.max(0, Math.floor(cached)))
    }
    recompute()
  }

  const captureTurnBaseline = () => {
    sync()
    return { input: totalInputTokens, cached: totalCachedInputTokens, output: totalOutputTokens }
  }

  const noteStreamEvent = (
    eventTag: string,
    usage:
      | {
          readonly inputTokens?: number | undefined
          readonly cachedInputTokens?: number | undefined
          readonly outputTokens?: number | undefined
        }
      | undefined,
    baseline: { readonly input: number; readonly cached: number; readonly output: number }
  ): boolean => {
    if (hasLiveSessionExportStats) {
      sync()
      if (eventTag === "Done") {
        if (usage) {
          totalInputTokens = Math.max(
            totalInputTokens,
            baseline.input + Math.max(0, Math.floor(usage.inputTokens ?? 0))
          )
          totalCachedInputTokens = Math.max(
            totalCachedInputTokens,
            baseline.cached + Math.max(0, Math.floor(usage.cachedInputTokens ?? 0))
          )
          totalOutputTokens = Math.max(
            totalOutputTokens,
            baseline.output + Math.max(0, Math.floor(usage.outputTokens ?? 0))
          )
          recompute()
        }
        return true
      }
      return false
    }
    if (eventTag === "Done" && usage) {
      totalInputTokens += Math.max(0, Math.floor(usage.inputTokens ?? 0))
      totalCachedInputTokens += Math.max(0, Math.floor(usage.cachedInputTokens ?? 0))
      totalOutputTokens += Math.max(0, Math.floor(usage.outputTokens ?? 0))
      recompute()
      return true
    }
    return false
  }

  return {
    sync,
    captureTurnBaseline,
    noteStreamEvent,
    getEstimatedUsd: (): number => {
      sync()
      return estimatedUsd
    },
    getTotals: (): LiveSubagentUsageTotals => {
      sync()
      return {
        model: input.model,
        inputTokens: totalInputTokens,
        cachedInputTokens: totalCachedInputTokens,
        outputTokens: totalOutputTokens,
        listCostUsd: estimatedUsd
      }
    }
  }
}
