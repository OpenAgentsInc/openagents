// Firm reason: 6 (Approved packages/agent TypeScript module — Terminal-Bench cached-token USD cost accounting, local GPU amortization, and accuracy-vs-cost Pareto frontier analysis with Wilson 95% CIs and paired McNemar neighbor significance).
import { computeExactMcNemarOneSidedP } from "@openagentsinc/shared/tb-sprt-calibration.ts"

export type TBenchPricingSource =
  | "cli-override"
  | "live-catalog"
  | "builtin-table"
  | "gpu-hourly"
  | "zero-local"

export interface TBenchPricingRates {
  /** USD per 1,000,000 uncached input tokens. */
  readonly inputPerMillionUsd: number
  /** USD per 1,000,000 cached read input tokens. */
  readonly cachedInputPerMillionUsd: number
  /** Optional USD per 1,000,000 prompt-cache creation/write input tokens (e.g. Anthropic 5m cache writes). */
  readonly cacheWritePerMillionUsd?: number | undefined
  /** USD per 1,000,000 output (including reasoning/thinking) tokens. */
  readonly outputPerMillionUsd: number
  /** Optional amortized USD/hour compute rate for local/self-hosted GPU runs. */
  readonly gpuHourlyUsd?: number | undefined
  /** Provenance of the active pricing rates. */
  readonly source: TBenchPricingSource
}

export interface TBenchPricingOverrides {
  readonly inputPerMillionUsd?: number | undefined
  readonly cachedInputPerMillionUsd?: number | undefined
  readonly cacheWritePerMillionUsd?: number | undefined
  readonly outputPerMillionUsd?: number | undefined
  readonly gpuHourlyUsd?: number | undefined
}

export interface TBenchTrialCostBreakdown {
  readonly uncachedPromptTokens: number
  readonly cachedPromptTokens: number
  readonly apiCostUsd: number
  readonly computeCostUsd: number
  readonly totalCostUsd: number
}

interface BuiltinPricingRule {
  readonly match: (normModel: string, normProvider: string) => boolean
  readonly rates: Omit<TBenchPricingRates, "source">
}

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

export const isLocalTBenchProvider = (provider: string): boolean => {
  const norm = provider.trim().toLowerCase()
  return LOCAL_PROVIDERS.has(norm) || norm.startsWith("psionic-")
}

/**
 * Built-in USD per 1M token pricing fallback table aligned with live
 * `https://openagents.com/api/v1/models` (2026-12-18) plus standard API tiers.
 */
const BUILTIN_PRICING_RULES: ReadonlyArray<BuiltinPricingRule> = [
  // OpenAgents Cloud Psionic models (checked before local prefix rules so
  // `openagents/pq4a` on OpenAgents Cloud uses live API rates, not $0 local).
  {
    match: (m) => m === "openagents/pq4a-confidential" || m === "pq4a-confidential",
    rates: { inputPerMillionUsd: 0.027, cachedInputPerMillionUsd: 0.00135, outputPerMillionUsd: 0.162 }
  },
  {
    match: (m) => m === "openagents/pq4a",
    rates: { inputPerMillionUsd: 0.0216, cachedInputPerMillionUsd: 0.00108, outputPerMillionUsd: 0.1296 }
  },
  {
    match: (m) => m === "openagents/psionic-deepseek-v41-1214-confidential",
    rates: { inputPerMillionUsd: 0.095, cachedInputPerMillionUsd: 0.0019, outputPerMillionUsd: 0.38 }
  },
  {
    match: (m) => m === "openagents/psionic-deepseek-v41-1214-maya-confidential",
    rates: { inputPerMillionUsd: 0.092, cachedInputPerMillionUsd: 0.00184, outputPerMillionUsd: 0.368 }
  },
  {
    match: (m) =>
      m === "openagents/psionic-deepseek-v41-1214" ||
      m === "openagents/psionic-deepseek-v41-1214-uncensored" ||
      m.includes("deepseek-v4.1-flash") ||
      m.includes("deepseek-v41"),
    rates: { inputPerMillionUsd: 0.09, cachedInputPerMillionUsd: 0.0018, outputPerMillionUsd: 0.36 }
  },
  {
    match: (m) => m.includes("deepseek-v4-pro"),
    rates: { inputPerMillionUsd: 0.4, cachedInputPerMillionUsd: 0.04, outputPerMillionUsd: 1.6 }
  },
  {
    match: (m) => m.startsWith("openagents/inkling-2-mini"),
    rates: { inputPerMillionUsd: 0, cachedInputPerMillionUsd: 0, outputPerMillionUsd: 0 }
  },
  {
    match: (m) => m === "mesh-moa",
    rates: { inputPerMillionUsd: 0.6, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 2.4 }
  },
  // Local / zero API-cost models
  {
    match: (m, p) =>
      isLocalTBenchProvider(p) ||
      m.startsWith("local/") ||
      m.startsWith("ollama/") ||
      m.startsWith("psionic/") ||
      m === "pq4a",
    rates: { inputPerMillionUsd: 0, cachedInputPerMillionUsd: 0, outputPerMillionUsd: 0 }
  },
  // Google Gemini (published Google AI Studio Standard Paid Tier list rates)
  {
    match: (m) => m === "google/gemini-helium" || m === "openagents/helium" || m.includes("gemini-helium"),
    rates: { inputPerMillionUsd: 1.5, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 7.5 }
  },
  {
    match: (m) => m === "google/gemini-4-neon" || m === "openagents/neon" || m.includes("gemini-4-neon"),
    rates: { inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.15, outputPerMillionUsd: 15.0 }
  },
  {
    match: (m) => m === "google/gemini-4-carbon" || m === "openagents/carbon" || m.includes("gemini-4-carbon"),
    rates: { inputPerMillionUsd: 4.0, cachedInputPerMillionUsd: 0.2, outputPerMillionUsd: 20.0 }
  },
  {
    match: (m) => m.includes("gemini") && m.includes("flash"),
    rates: { inputPerMillionUsd: 0.3, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 2.5 }
  },
  {
    match: (m) => m.includes("gemini"),
    rates: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.3125, outputPerMillionUsd: 10.0 }
  },
  // Anthropic (published GA / Vercel AI Gateway Standard per-1M USD rates)
  {
    match: (m) =>
      m.includes("claude-opus-5.6") ||
      m.includes("claude-opus-5-6") ||
      m.includes("claude-opus-5.5") ||
      m.includes("claude-opus-5-5"),
    rates: {
      inputPerMillionUsd: 4.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 5.0,
      outputPerMillionUsd: 20.0
    }
  },
  {
    match: (m) => m.includes("claude-opus-5") || m.includes("claude-opus-4.8") || m.includes("claude-opus-4.7") || m.includes("claude-opus-4.6") || m.includes("claude-opus-4.5"),
    rates: {
      inputPerMillionUsd: 5.0,
      cachedInputPerMillionUsd: 0.5,
      cacheWritePerMillionUsd: 6.25,
      outputPerMillionUsd: 25.0
    }
  },
  {
    match: (m) =>
      m.includes("claude-sonnet-5.6") ||
      m.includes("claude-sonnet-5-6") ||
      m.includes("claude-sonnet-5.5") ||
      m.includes("claude-sonnet-5-5"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.1,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 10.0
    }
  },
  {
    match: (m) => m.includes("claude-sonnet-5"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 10.0
    }
  },
  {
    match: (m) => m.includes("claude-opus-4") || m.includes("claude-4-opus"),
    rates: { inputPerMillionUsd: 15.0, cachedInputPerMillionUsd: 1.5, outputPerMillionUsd: 75.0 }
  },
  {
    match: (m) => m.includes("claude-sonnet"),
    rates: { inputPerMillionUsd: 3.0, cachedInputPerMillionUsd: 0.3, outputPerMillionUsd: 15.0 }
  },
  {
    match: (m) => m.includes("claude-haiku-5.5") || m.includes("claude-haiku-5-5") || m.includes("claude-haiku-5"),
    rates: {
      inputPerMillionUsd: 0.1,
      cachedInputPerMillionUsd: 0.01,
      cacheWritePerMillionUsd: 0.125,
      outputPerMillionUsd: 0.5
    }
  },
  {
    match: (m) => m.includes("claude-haiku-4.5") || m.includes("claude-haiku-4-5"),
    rates: {
      inputPerMillionUsd: 1.0,
      cachedInputPerMillionUsd: 0.1,
      cacheWritePerMillionUsd: 1.25,
      outputPerMillionUsd: 5.0
    }
  },
  {
    match: (m) => m.includes("claude-haiku"),
    rates: { inputPerMillionUsd: 0.8, cachedInputPerMillionUsd: 0.08, outputPerMillionUsd: 4.0 }
  },
  // OpenAI (published OpenAI Standard Tier / Vercel AI Gateway GA per-1M token list rates, <272K context tier, incl. 30m cache-write)
  {
    match: (m) => m.includes("gpt-6.3-astra-fast") || m.includes("gpt-6.2-astra-fast"),
    rates: {
      inputPerMillionUsd: 16.0,
      cachedInputPerMillionUsd: 0.8,
      cacheWritePerMillionUsd: 20.0,
      outputPerMillionUsd: 80.0
    }
  },
  {
    match: (m) => m.includes("gpt-6.3-astra") || m.includes("gpt-6.2-astra"),
    rates: {
      inputPerMillionUsd: 8.0,
      cachedInputPerMillionUsd: 0.4,
      cacheWritePerMillionUsd: 10.0,
      outputPerMillionUsd: 40.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-astra-fast"),
    rates: {
      inputPerMillionUsd: 20.0,
      cachedInputPerMillionUsd: 2.0,
      cacheWritePerMillionUsd: 25.0,
      outputPerMillionUsd: 100.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-astra"),
    rates: {
      inputPerMillionUsd: 10.0,
      cachedInputPerMillionUsd: 1.0,
      cacheWritePerMillionUsd: 12.5,
      outputPerMillionUsd: 50.0
    }
  },
  {
    match: (m) => m.includes("gpt-6.2-sol-fast") || m.includes("gpt-6.1-sol-fast"),
    rates: {
      inputPerMillionUsd: 4.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 5.0,
      outputPerMillionUsd: 20.0
    }
  },
  {
    match: (m) => m.includes("gpt-6.2-sol") || m.includes("gpt-6.1-sol"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.1,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 10.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-sol-fast"),
    rates: {
      inputPerMillionUsd: 4.0,
      cachedInputPerMillionUsd: 0.4,
      cacheWritePerMillionUsd: 5.0,
      outputPerMillionUsd: 20.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-sol"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 10.0
    }
  },
  {
    match: (m) => m.includes("gpt-6.1-terra-fast"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.1,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 10.0
    }
  },
  {
    match: (m) => m.includes("gpt-6.1-terra"),
    rates: {
      inputPerMillionUsd: 1.0,
      cachedInputPerMillionUsd: 0.05,
      cacheWritePerMillionUsd: 1.25,
      outputPerMillionUsd: 5.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-luna-fast"),
    rates: {
      inputPerMillionUsd: 0.2,
      cachedInputPerMillionUsd: 0.02,
      cacheWritePerMillionUsd: 0.25,
      outputPerMillionUsd: 1.0
    }
  },
  {
    match: (m) => m.includes("gpt-6-luna") || m.includes("gpt-reserve"),
    rates: {
      inputPerMillionUsd: 0.1,
      cachedInputPerMillionUsd: 0.01,
      cacheWritePerMillionUsd: 0.125,
      outputPerMillionUsd: 0.5
    }
  },
  {
    match: (m) => m.includes("gpt-5.6-sol"),
    rates: {
      inputPerMillionUsd: 5.0,
      cachedInputPerMillionUsd: 0.5,
      cacheWritePerMillionUsd: 6.25,
      outputPerMillionUsd: 30.0
    }
  },
  {
    match: (m) => m.includes("gpt-5.5"),
    rates: { inputPerMillionUsd: 5.0, cachedInputPerMillionUsd: 0.5, outputPerMillionUsd: 30.0 }
  },
  {
    match: (m) => m.includes("gpt-5.6-terra"),
    rates: {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 12.0
    }
  },
  {
    match: (m) => m.includes("gpt-5.6-luna"),
    rates: {
      inputPerMillionUsd: 0.2,
      cachedInputPerMillionUsd: 0.02,
      cacheWritePerMillionUsd: 0.25,
      outputPerMillionUsd: 1.2
    }
  },
  {
    match: (m) => m.includes("gpt-5.4-mini"),
    rates: { inputPerMillionUsd: 0.75, cachedInputPerMillionUsd: 0.075, outputPerMillionUsd: 4.5 }
  },
  {
    match: (m) => m.includes("gpt-5.4-nano"),
    rates: { inputPerMillionUsd: 0.2, cachedInputPerMillionUsd: 0.02, outputPerMillionUsd: 1.25 }
  },
  {
    match: (m) => m.includes("gpt-5.4"),
    rates: { inputPerMillionUsd: 2.5, cachedInputPerMillionUsd: 0.25, outputPerMillionUsd: 15.0 }
  },
  {
    match: (m) => m.includes("gpt-5.3-codex") || m.includes("gpt-5.2-codex") || m.includes("gpt-5.2"),
    rates: { inputPerMillionUsd: 1.75, cachedInputPerMillionUsd: 0.175, outputPerMillionUsd: 14.0 }
  },
  {
    match: (m) => m.includes("gpt-5.1-codex-mini") || m.includes("gpt-5-mini"),
    rates: { inputPerMillionUsd: 0.25, cachedInputPerMillionUsd: 0.03, outputPerMillionUsd: 2.0 }
  },
  {
    match: (m) => m.includes("gpt-5.1") || m.includes("gpt-5-codex"),
    rates: { inputPerMillionUsd: 1.25, cachedInputPerMillionUsd: 0.125, outputPerMillionUsd: 10.0 }
  },
  {
    match: (m) => m.includes("gpt-4.1-mini") || m.includes("gpt-4o-mini"),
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
  // OpenAgents auto-router
  {
    match: (m) => m === "openagents",
    rates: { inputPerMillionUsd: 1.5, cachedInputPerMillionUsd: 0.375, outputPerMillionUsd: 6.0 }
  }
]

const DEFAULT_API_RATES: Omit<TBenchPricingRates, "source"> = {
  inputPerMillionUsd: 1.0,
  cachedInputPerMillionUsd: 0.25,
  outputPerMillionUsd: 4.0
}

/**
 * Parses `/api/v1/models` responses (such as OpenAgents Cloud's live pricing payload)
 * into a lowercase `modelId/alias -> TBenchPricingRates` map.
 */
export const parseOpenAgentsModelCatalogPricing = (
  payload: unknown
): Map<string, TBenchPricingRates> => {
  const out = new Map<string, TBenchPricingRates>()
  if (!payload || typeof payload !== "object") return out
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return out

  const toNum = (v: unknown): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v
    if (typeof v === "string" && v.trim().length > 0) {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0) return n
    }
    return undefined
  }

  for (const item of data) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
    if (!id) continue

    let input: number | undefined
    let cached: number | undefined
    let output: number | undefined

    // Format A: OpenAgents Cloud (`pricing.input_per_million`, etc.)
    const pricing = rec["pricing"] as Record<string, unknown> | undefined
    if (pricing && typeof pricing === "object") {
      input = toNum(pricing["input_per_million"])
      output = toNum(pricing["output_per_million"])
      cached = toNum(pricing["cache_read_input_per_million"])
    }

    // Format B: OpenCode / OpenAI-compatible catalog (`cost.text.input.price`, `cost.text.input.cache.read`, `cost.text.output.price`)
    if (input === undefined || output === undefined) {
      const cost = rec["cost"] as Record<string, unknown> | undefined
      const textCost = (cost?.["text"] ?? cost) as Record<string, unknown> | undefined
      if (textCost && typeof textCost === "object") {
        const inObj = textCost["input"] as Record<string, unknown> | number | undefined
        const outObj = textCost["output"] as Record<string, unknown> | number | undefined
        if (typeof inObj === "number" || typeof inObj === "string") {
          input = toNum(inObj)
        } else if (inObj && typeof inObj === "object") {
          input = toNum(inObj["price"])
          const cacheObj = inObj["cache"] as Record<string, unknown> | undefined
          if (cacheObj && typeof cacheObj === "object") {
            cached = toNum(cacheObj["read"])
          }
        }
        if (typeof outObj === "number" || typeof outObj === "string") {
          output = toNum(outObj)
        } else if (outObj && typeof outObj === "object") {
          output = toNum(outObj["price"])
        }
      }
    }

    if (input === undefined || output === undefined) continue
    const rates: TBenchPricingRates = {
      inputPerMillionUsd: input,
      cachedInputPerMillionUsd: cached ?? input,
      outputPerMillionUsd: output,
      source: "live-catalog"
    }
    out.set(id.toLowerCase(), rates)
    const aliases = rec["aliases"]
    if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        if (typeof alias === "string" && alias.trim().length > 0) {
          out.set(alias.trim().toLowerCase(), rates)
        }
      }
    }
  }
  return out
}

/**
 * Returns true for any third-party proprietary frontier model (Google Gemini,
 * Anthropic Claude, OpenAI GPT / o-series) — including OpenAgents Cloud aliases
 * (`openagents/neon`, `openagents/carbon`, `openagents/helium`).
 *
 * Per strict owner benchmark policy (2026-12-24), third-party frontier models MUST
 * ALWAYS be priced at their published vendor GA On-Demand list rates in `BUILTIN_PRICING_RULES`
 * and NEVER overridden by discounted gateway/catalog rates from `/api/v1/models`.
 */
export const isThirdPartyVendorGaModel = (normModel: string): boolean => {
  const m = normModel.trim().toLowerCase()
  return (
    m.startsWith("google/") ||
    m.includes("gemini") ||
    m === "openagents/neon" ||
    m === "neon" ||
    m === "openagents/carbon" ||
    m === "carbon" ||
    m === "openagents/helium" ||
    m === "helium" ||
    m.startsWith("anthropic/") ||
    m.includes("claude") ||
    m.startsWith("openai/") ||
    m.startsWith("gpt-") ||
    m.includes("/gpt-") ||
    m === "o1" ||
    m.startsWith("o1-") ||
    m === "o3" ||
    m.startsWith("o3-") ||
    m === "o4" ||
    m.startsWith("o4-")
  )
}

export const resolveTBenchModelPricing = (input: {
  readonly model: string
  readonly provider?: string | undefined
  readonly liveCatalogPricing?: ReadonlyMap<string, TBenchPricingRates> | undefined
  readonly overrides?: TBenchPricingOverrides | undefined
}): TBenchPricingRates => {
  const normModel = input.model.trim().toLowerCase()
  const normProvider = (input.provider ?? "").trim().toLowerCase()
  const ov = input.overrides

  let base: TBenchPricingRates | undefined
  const liveHit = isThirdPartyVendorGaModel(normModel)
    ? undefined
    : input.liveCatalogPricing?.get(normModel)
  if (liveHit) {
    base = liveHit
  } else {
    for (const rule of BUILTIN_PRICING_RULES) {
      if (rule.match(normModel, normProvider)) {
        const isZero =
          rule.rates.inputPerMillionUsd === 0 &&
          rule.rates.cachedInputPerMillionUsd === 0 &&
          rule.rates.outputPerMillionUsd === 0
        base = {
          ...rule.rates,
          source: isZero && isLocalTBenchProvider(normProvider) ? "zero-local" : "builtin-table"
        }
        break
      }
    }
  }
  if (!base) {
    base = { ...DEFAULT_API_RATES, source: "builtin-table" }
  }

  const hasTokenOverride =
    ov?.inputPerMillionUsd !== undefined ||
    ov?.cachedInputPerMillionUsd !== undefined ||
    ov?.outputPerMillionUsd !== undefined
  const gpuHourlyUsd =
    ov?.gpuHourlyUsd !== undefined && Number.isFinite(ov.gpuHourlyUsd) && ov.gpuHourlyUsd > 0
      ? ov.gpuHourlyUsd
      : base.gpuHourlyUsd

  const inputPerMillionUsd =
    ov?.inputPerMillionUsd !== undefined && Number.isFinite(ov.inputPerMillionUsd)
      ? Math.max(0, ov.inputPerMillionUsd)
      : base.inputPerMillionUsd
  const cachedInputPerMillionUsd =
    ov?.cachedInputPerMillionUsd !== undefined && Number.isFinite(ov.cachedInputPerMillionUsd)
      ? Math.max(0, ov.cachedInputPerMillionUsd)
      : base.cachedInputPerMillionUsd
  const outputPerMillionUsd =
    ov?.outputPerMillionUsd !== undefined && Number.isFinite(ov.outputPerMillionUsd)
      ? Math.max(0, ov.outputPerMillionUsd)
      : base.outputPerMillionUsd

  const cacheWritePerMillionUsd =
    ov?.cacheWritePerMillionUsd !== undefined && Number.isFinite(ov.cacheWritePerMillionUsd)
      ? Math.max(0, ov.cacheWritePerMillionUsd)
      : base.cacheWritePerMillionUsd

  const source: TBenchPricingSource = hasTokenOverride
    ? "cli-override"
    : base.source === "zero-local" && gpuHourlyUsd && gpuHourlyUsd > 0
      ? "gpu-hourly"
      : base.source

  return {
    inputPerMillionUsd,
    cachedInputPerMillionUsd,
    ...(cacheWritePerMillionUsd !== undefined ? { cacheWritePerMillionUsd } : {}),
    outputPerMillionUsd,
    ...(gpuHourlyUsd !== undefined ? { gpuHourlyUsd } : {}),
    source
  }
}

export const computeTBenchTrialCost = (input: {
  readonly promptTokens: number
  readonly cachedPromptTokens?: number | undefined
  readonly cacheWritePromptTokens?: number | undefined
  readonly decodeTokens: number
  readonly tAgentSec: number
  readonly rates: TBenchPricingRates
}): TBenchTrialCostBreakdown => {
  const totalPrompt = Math.max(0, Math.round(input.promptTokens))
  const cachedPromptTokens = Math.min(
    totalPrompt,
    Math.max(0, Math.round(input.cachedPromptTokens ?? 0))
  )
  const uncachedPromptTokens = Math.max(0, totalPrompt - cachedPromptTokens)
  const cacheWritePromptTokens = Math.min(
    uncachedPromptTokens,
    Math.max(0, Math.round(input.cacheWritePromptTokens ?? 0))
  )
  const pureUncachedPromptTokens = Math.max(0, uncachedPromptTokens - cacheWritePromptTokens)
  const cacheWriteRate = input.rates.cacheWritePerMillionUsd ?? input.rates.inputPerMillionUsd
  const decodeTokens = Math.max(0, Math.round(input.decodeTokens))
  const tAgentSec = Math.max(0, Number.isFinite(input.tAgentSec) ? input.tAgentSec : 0)

  const apiCostUsd =
    (pureUncachedPromptTokens * input.rates.inputPerMillionUsd +
      cacheWritePromptTokens * cacheWriteRate +
      cachedPromptTokens * input.rates.cachedInputPerMillionUsd +
      decodeTokens * input.rates.outputPerMillionUsd) /
    1_000_000

  const gpuRate = input.rates.gpuHourlyUsd ?? 0
  const computeCostUsd = gpuRate > 0 ? (tAgentSec / 3600) * gpuRate : 0

  return {
    uncachedPromptTokens,
    cachedPromptTokens,
    apiCostUsd,
    computeCostUsd,
    totalCostUsd: apiCostUsd + computeCostUsd
  }
}

// ---------------------------------------------------------------------------
// Pareto Frontier Calculation, Wilson CIs, Paired McNemar Neighbor Checks,
// Markdown Scorecard & Self-Contained SVG Scatter Plot
// ---------------------------------------------------------------------------

export interface TBenchWilsonCI95 {
  readonly low: number
  readonly high: number
  readonly successes: number
  readonly trials: number
}

/**
 * Wilson score 95% confidence interval (`z = 1.959964`) for binomial pass rate.
 * Well-behaved even at 0% or 100% pass rates on small splits (`N = 8..24`).
 */
export const computeWilsonCI95 = (successes: number, trials: number): TBenchWilsonCI95 => {
  const n = Math.max(0, trials)
  if (n <= 0) return { low: 0, high: 0, successes: 0, trials: 0 }
  const k = Math.max(0, Math.min(n, successes))
  const p = k / n
  const z = 1.959963984540054
  const z2 = z * z
  const denom = 1 + z2 / n
  const center = (p + z2 / (2 * n)) / denom
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom
  return {
    low: k <= 0 ? 0 : Math.max(0, center - half),
    high: k >= n ? 1 : Math.min(1, center + half),
    successes: k,
    trials: n
  }
}

export interface TBenchParetoPointInput {
  readonly id: string
  readonly label?: string | undefined
  readonly model: string
  readonly effort?: string | undefined
  readonly provider?: string | undefined
  readonly harnessCommit?: string | undefined
  readonly hardwareTier?: string | undefined
  readonly suiteSplit: string
  readonly tbGitCommit?: string | undefined
  readonly activeTasks: number
  readonly kTrials: number
  readonly passAt1: number
  readonly passAtK?: number | undefined
  readonly costPerTaskUsd: number
  readonly apiCostPerTaskUsd?: number | undefined
  readonly computeCostPerTaskUsd?: number | undefined
  readonly totalCostUsd?: number | undefined
  readonly meanTAgentSec: number
  readonly meanTurns: number
  readonly promptTokens: number
  readonly cachedPromptTokens?: number | undefined
  readonly decodeTokens: number
  /**
   * Optional per-task pass rate (`0..1` or boolean) keyed by `taskSlug` for exact
   * paired McNemar significance testing between adjacent frontier points.
   */
  readonly perTaskOutcomes?: Readonly<Record<string, boolean | number>> | undefined
}

export interface TBenchParetoPoint {
  readonly id: string
  readonly label: string
  readonly model: string
  readonly effort: string
  readonly provider: string
  readonly harnessCommit: string
  readonly hardwareTier: string
  readonly suiteSplit: string
  readonly tbGitCommit: string
  readonly activeTasks: number
  readonly kTrials: number
  readonly passAt1: number
  readonly passAtK: number
  readonly wilsonCi95: TBenchWilsonCI95
  readonly xValue: number
  readonly costPerTaskUsd: number
  readonly apiCostPerTaskUsd: number
  readonly computeCostPerTaskUsd: number
  readonly totalCostUsd: number
  readonly costPerSolvedTaskUsd: number | null
  readonly meanTAgentSec: number
  readonly meanTurns: number
  readonly promptTokens: number
  readonly cachedPromptTokens: number
  readonly cacheHitRate: number | null
  readonly decodeTokens: number
  readonly isParetoOptimal: boolean
  readonly paretoRank: number | null
  readonly dominatedById: string | null
  readonly perTaskOutcomes?: Readonly<Record<string, boolean | number>> | undefined
}

export interface TBenchParetoNeighborStep {
  readonly fromId: string
  readonly fromLabel: string
  readonly toId: string
  readonly toLabel: string
  readonly deltaPassAt1: number
  readonly deltaX: number
  readonly xMultiple: number | null
  readonly marginalXPerPassPp: number | null
  readonly sharedTasks: number
  readonly discordantRescues: number | null
  readonly discordantRegressions: number | null
  readonly mcnemarOneSidedPValue: number | null
  readonly statisticallyResolved: boolean | null
}

export interface TBenchParetoFrontierOptions {
  readonly split?: string | undefined
  readonly tbGitCommit?: string | undefined
  readonly xAxis?: "cost" | "latency" | undefined
  readonly costMode?: "total" | "api" | "compute" | undefined
  readonly significanceAlpha?: number | undefined
}

export interface TBenchParetoFrontierReport {
  readonly schema: "openagents.tbench.pareto-frontier.v1"
  readonly generatedAt: string
  readonly splitFilter: string | null
  readonly tbGitCommitFilter: string | null
  readonly xAxis: "cost" | "latency"
  readonly costMode: "total" | "api" | "compute"
  readonly significanceAlpha: number
  readonly totalPoints: number
  readonly frontierCount: number
  readonly dominatedCount: number
  readonly frontier: ReadonlyArray<TBenchParetoPoint>
  readonly dominated: ReadonlyArray<TBenchParetoPoint>
  readonly points: ReadonlyArray<TBenchParetoPoint>
  readonly neighborSteps: ReadonlyArray<TBenchParetoNeighborStep>
}

export const computeTBenchParetoFrontier = (
  inputs: ReadonlyArray<TBenchParetoPointInput>,
  options: TBenchParetoFrontierOptions = {}
): TBenchParetoFrontierReport => {
  const xAxis = options.xAxis ?? "cost"
  const costMode = options.costMode ?? "total"
  const alpha = options.significanceAlpha ?? 0.05

  const filtered = inputs.filter((p) => {
    if (options.split && p.suiteSplit !== options.split) return false
    if (options.tbGitCommit && p.tbGitCommit && p.tbGitCommit !== options.tbGitCommit) return false
    return Number.isFinite(p.passAt1) && Number.isFinite(p.costPerTaskUsd)
  })

  const normalized = filtered.map((p) => {
    const passAt1 = Math.max(0, Math.min(1, p.passAt1))
    const passAtK = Math.max(passAt1, Math.min(1, p.passAtK ?? passAt1))
    const costPerTaskUsd = Math.max(0, p.costPerTaskUsd)
    const apiCostPerTaskUsd = Math.max(0, p.apiCostPerTaskUsd ?? costPerTaskUsd)
    const computeCostPerTaskUsd = Math.max(0, p.computeCostPerTaskUsd ?? 0)
    const selectedCost =
      costMode === "api"
        ? apiCostPerTaskUsd
        : costMode === "compute"
          ? computeCostPerTaskUsd
          : costPerTaskUsd
    const xValue = xAxis === "latency" ? Math.max(0, p.meanTAgentSec) : selectedCost
    const totalTrials = Math.max(0, p.activeTasks * Math.max(1, p.kTrials))
    const wilsonCi95 = computeWilsonCI95(passAt1 * totalTrials, totalTrials)
    const promptTokens = Math.max(0, Math.round(p.promptTokens))
    const cachedPromptTokens = Math.min(promptTokens, Math.max(0, Math.round(p.cachedPromptTokens ?? 0)))
    const cacheHitRate = promptTokens > 0 ? cachedPromptTokens / promptTokens : null
    const effort = p.effort?.trim() || "default"
    const label =
      p.label?.trim() ||
      (effort !== "default" ? `${p.model} (${effort})` : p.model)
    const totalCostUsd =
      p.totalCostUsd !== undefined ? Math.max(0, p.totalCostUsd) : costPerTaskUsd * Math.max(1, totalTrials)

    return {
      id: p.id,
      label,
      model: p.model,
      effort,
      provider: p.provider?.trim() || "unknown",
      harnessCommit: p.harnessCommit?.trim() || "unknown",
      hardwareTier: p.hardwareTier?.trim() || "unknown",
      suiteSplit: p.suiteSplit,
      tbGitCommit: p.tbGitCommit?.trim() || "unknown",
      activeTasks: Math.max(0, Math.round(p.activeTasks)),
      kTrials: Math.max(1, Math.round(p.kTrials)),
      passAt1,
      passAtK,
      wilsonCi95,
      xValue,
      costPerTaskUsd,
      apiCostPerTaskUsd,
      computeCostPerTaskUsd,
      totalCostUsd,
      costPerSolvedTaskUsd: passAt1 > 0 ? selectedCost / passAt1 : null,
      meanTAgentSec: Math.max(0, p.meanTAgentSec),
      meanTurns: Math.max(0, p.meanTurns),
      promptTokens,
      cachedPromptTokens,
      cacheHitRate,
      decodeTokens: Math.max(0, Math.round(p.decodeTokens)),
      perTaskOutcomes: p.perTaskOutcomes
    }
  })

  // Disambiguate duplicate labels automatically by appending compact id suffix
  const labelCounts = new Map<string, number>()
  for (const item of normalized) {
    labelCounts.set(item.label, (labelCounts.get(item.label) ?? 0) + 1)
  }
  for (const item of normalized) {
    if ((labelCounts.get(item.label) ?? 0) > 1) {
      item.label = `${item.label} [${item.id}]`
    }
  }

  // Sort by xValue ascending; for equal xValue, higher passAt1 first, then faster latency, then id.
  normalized.sort(
    (a, b) =>
      a.xValue - b.xValue ||
      b.passAt1 - a.passAt1 ||
      a.meanTAgentSec - b.meanTAgentSec ||
      a.id.localeCompare(b.id)
  )

  const EPS = 1e-12
  const frontier: Array<TBenchParetoPoint> = []
  const dominated: Array<TBenchParetoPoint> = []
  let bestPass = -1

  for (const item of normalized) {
    if (item.passAt1 > bestPass + EPS) {
      bestPass = item.passAt1
      frontier.push({
        ...item,
        isParetoOptimal: true,
        paretoRank: frontier.length + 1,
        dominatedById: null
      })
    } else {
      // Find best dominating frontier point (already has xValue <= item.xValue and passAt1 >= item.passAt1)
      let dominator = frontier[frontier.length - 1] ?? null
      for (const f of frontier) {
        if (f.xValue <= item.xValue + EPS && f.passAt1 >= item.passAt1 - EPS) {
          if (
            !dominator ||
            f.passAt1 > dominator.passAt1 + EPS ||
            (Math.abs(f.passAt1 - dominator.passAt1) <= EPS && f.xValue < dominator.xValue)
          ) {
            dominator = f
          }
        }
      }
      dominated.push({
        ...item,
        isParetoOptimal: false,
        paretoRank: null,
        dominatedById: dominator?.id ?? null
      })
    }
  }

  const neighborSteps: Array<TBenchParetoNeighborStep> = []
  for (let i = 1; i < frontier.length; i += 1) {
    const prev = frontier[i - 1]!
    const curr = frontier[i]!
    const deltaPassAt1 = curr.passAt1 - prev.passAt1
    const deltaX = curr.xValue - prev.xValue
    const xMultiple = prev.xValue > EPS ? curr.xValue / prev.xValue : null
    const marginalXPerPassPp = deltaPassAt1 > EPS ? deltaX / (deltaPassAt1 * 100) : null

    let sharedTasks = 0
    let rescues: number | null = null
    let regressions: number | null = null
    let pVal: number | null = null
    let resolved: boolean | null = null

    if (prev.perTaskOutcomes && curr.perTaskOutcomes) {
      let r = 0
      let g = 0
      for (const slug of Object.keys(prev.perTaskOutcomes)) {
        if (!(slug in curr.perTaskOutcomes)) continue
        sharedTasks += 1
        const prevPass = Boolean(
          typeof prev.perTaskOutcomes[slug] === "number"
            ? (prev.perTaskOutcomes[slug] as number) >= 0.5
            : prev.perTaskOutcomes[slug]
        )
        const currPass = Boolean(
          typeof curr.perTaskOutcomes[slug] === "number"
            ? (curr.perTaskOutcomes[slug] as number) >= 0.5
            : curr.perTaskOutcomes[slug]
        )
        if (!prevPass && currPass) r += 1
        else if (prevPass && !currPass) g += 1
      }
      if (sharedTasks > 0) {
        rescues = r
        regressions = g
        pVal = computeExactMcNemarOneSidedP(r, g)
        resolved = pVal < alpha
      }
    }

    neighborSteps.push({
      fromId: prev.id,
      fromLabel: prev.label,
      toId: curr.id,
      toLabel: curr.label,
      deltaPassAt1,
      deltaX,
      xMultiple,
      marginalXPerPassPp,
      sharedTasks,
      discordantRescues: rescues,
      discordantRegressions: regressions,
      mcnemarOneSidedPValue: pVal,
      statisticallyResolved: resolved
    })
  }

  const points = [...frontier, ...dominated].sort(
    (a, b) => a.xValue - b.xValue || b.passAt1 - a.passAt1 || a.id.localeCompare(b.id)
  )

  return {
    schema: "openagents.tbench.pareto-frontier.v1",
    generatedAt: new Date().toISOString(),
    splitFilter: options.split ?? null,
    tbGitCommitFilter: options.tbGitCommit ?? null,
    xAxis,
    costMode,
    significanceAlpha: alpha,
    totalPoints: points.length,
    frontierCount: frontier.length,
    dominatedCount: dominated.length,
    frontier,
    dominated,
    points,
    neighborSteps
  }
}

const fmtUsd = (v: number | null): string => {
  if (v === null || !Number.isFinite(v)) return "—"
  if (v === 0) return "$0.0000"
  if (v < 0.01) return `$${v.toFixed(5)}`
  if (v < 1) return `$${v.toFixed(4)}`
  return `$${v.toFixed(2)}`
}

const fmtPct = (v: number | null): string =>
  v === null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`

export const renderTBenchParetoMarkdown = (report: TBenchParetoFrontierReport): string => {
  const xLabel = report.xAxis === "latency" ? "Mean T_agent (s)" : "Cost / Task"
  const lines: Array<string> = [
    `# Terminal-Bench Pareto Frontier (${report.splitFilter ?? "all splits"})`,
    "",
    `- **X-axis:** ${report.xAxis === "latency" ? "Wall-clock latency (`tAgentSec`)" : `USD per task (${report.costMode} cost)`}`,
    `- **Points evaluated:** ${report.totalPoints} (${report.frontierCount} on Pareto frontier, ${report.dominatedCount} dominated)`,
    `- **Generated:** \`${report.generatedAt}\``,
    "",
    "## 1. All Configurations (Sorted by Cost / Latency)",
    "",
    `| Status | Config | Tasks (k) | Pass@1 (95% Wilson CI) | ${xLabel} | Cost / Solved | Cache Hit | Mean Turns | Mean T_agent |`,
    `| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`
  ]

  for (const p of report.points) {
    const status = p.isParetoOptimal ? `**Frontier #${p.paretoRank}**` : `Dominated`
    const xCell = report.xAxis === "latency" ? `${p.xValue.toFixed(1)}s` : fmtUsd(p.xValue)
    const ci = `[${(p.wilsonCi95.low * 100).toFixed(1)}%, ${(p.wilsonCi95.high * 100).toFixed(1)}%]`
    lines.push(
      `| ${status} | \`${p.label}\` | ${p.activeTasks} (k=${p.kTrials}) | **${fmtPct(p.passAt1)}** ${ci} | ${xCell} | ${fmtUsd(p.costPerSolvedTaskUsd)} | ${fmtPct(p.cacheHitRate)} | ${p.meanTurns.toFixed(1)} | ${p.meanTAgentSec.toFixed(1)}s |`
    )
  }

  if (report.neighborSteps.length > 0) {
    lines.push(
      "",
      "## 2. Adjacent Frontier Step Analysis",
      "",
      "| Step | Δ Pass@1 | Cost Ratio | Marginal Cost / +1pp | Paired McNemar (Rescues/Reg) | Statistically Resolved? |",
      "| :--- | :---: | :---: | :---: | :---: | :---: |"
    )
    for (const s of report.neighborSteps) {
      const ratio = s.xMultiple !== null ? `${s.xMultiple.toFixed(2)}×` : "—"
      const marginal =
        report.xAxis === "latency"
          ? s.marginalXPerPassPp !== null
            ? `+${s.marginalXPerPassPp.toFixed(1)}s`
            : "—"
          : fmtUsd(s.marginalXPerPassPp)
      const mcnemar =
        s.mcnemarOneSidedPValue !== null
          ? `p=${s.mcnemarOneSidedPValue.toFixed(4)} (${s.discordantRescues}/${s.discordantRegressions} on ${s.sharedTasks} tasks)`
          : "no paired tasks"
      const resolved =
        s.statisticallyResolved === null
          ? "—"
          : s.statisticallyResolved
            ? `Yes (p < ${report.significanceAlpha})`
            : `No (unresolved at α=${report.significanceAlpha})`
      lines.push(
        `| \`${s.fromLabel}\` -> \`${s.toLabel}\` | +${(s.deltaPassAt1 * 100).toFixed(1)} pp | ${ratio} | ${marginal} | ${mcnemar} | ${resolved} |`
      )
    }
  }

  if (report.dominated.length > 0) {
    lines.push("", "## 3. Dominated Configurations", "")
    const byId = new Map(report.points.map((p) => [p.id, p]))
    for (const d of report.dominated) {
      const dom = d.dominatedById ? byId.get(d.dominatedById) : undefined
      const domDesc = dom
        ? `\`${dom.label}\` (${fmtPct(dom.passAt1)} at ${report.xAxis === "latency" ? `${dom.xValue.toFixed(1)}s` : fmtUsd(dom.xValue)})`
        : "frontier"
      lines.push(
        `- \`${d.label}\` (${fmtPct(d.passAt1)} at ${report.xAxis === "latency" ? `${d.xValue.toFixed(1)}s` : fmtUsd(d.xValue)}) — dominated by ${domDesc}`
      )
    }
  }

  return `${lines.join("\n")}\n`
}

const escapeXml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/**
 * Renders a self-contained dark-ground (`#000000`) SVG scatter plot of Pass@1 vs
 * Cost/Task (log scale) with the Pareto frontier envelope and Wilson 95% CI whiskers.
 */
export const renderTBenchParetoSvg = (report: TBenchParetoFrontierReport): string => {
  const W = 880
  const H = 480
  const padL = 78
  const padR = 40
  const padT = 56
  const padB = 64
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const positiveXs = report.points.map((p) => p.xValue).filter((x) => x > 0)
  const minPosX = positiveXs.length > 0 ? Math.min(...positiveXs) : 0.001
  const maxPosX = positiveXs.length > 0 ? Math.max(...positiveXs) : 1
  const xFloor = minPosX * 0.5
  const xCeil = Math.max(maxPosX * 2, xFloor * 10)
  const logMin = Math.log10(xFloor)
  const logMax = Math.log10(xCeil)

  const mapX = (x: number): number => {
    const clamped = Math.max(xFloor, x)
    const t = (Math.log10(clamped) - logMin) / Math.max(1e-9, logMax - logMin)
    return padL + t * plotW
  }
  const mapY = (passRate: number): number => {
    const t = Math.max(0, Math.min(1, passRate))
    return padT + (1 - t) * plotH
  }

  const svg: Array<string> = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#000000"/>`,
    `<text x="${padL}" y="28" fill="#ffffff" font-family="Psionic Sans, sans-serif" font-size="16" font-weight="600">Terminal-Bench Pareto Frontier (${escapeXml(report.splitFilter ?? "all splits")})</text>`,
    `<text x="${padL}" y="45" fill="#9ca3af" font-family="Psionic Sans, sans-serif" font-size="11">Upper-left is optimal · solid ring = Pareto frontier · hollow = dominated · bars = 95% Wilson CI</text>`
  ]

  // Y gridlines (0%, 25%, 50%, 75%, 100%)
  for (const pct of [0, 0.25, 0.5, 0.75, 1]) {
    const y = mapY(pct)
    svg.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#1f2937" stroke-width="1"/>`,
      `<text x="${padL - 10}" y="${(y + 4).toFixed(1)}" fill="#9ca3af" text-anchor="end" font-family="Psionic Sans, sans-serif" font-size="11">${Math.round(pct * 100)}%</text>`
    )
  }

  // Log-scale X ticks
  const minDecade = Math.floor(logMin)
  const maxDecade = Math.ceil(logMax)
  for (let d = minDecade; d <= maxDecade; d += 1) {
    const val = 10 ** d
    if (val < xFloor * 0.99 || val > xCeil * 1.01) continue
    const x = mapX(val)
    const tickLabel = report.xAxis === "latency" ? `${val}s` : fmtUsd(val)
    svg.push(
      `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${H - padB}" stroke="#1f2937" stroke-width="1"/>`,
      `<text x="${x.toFixed(1)}" y="${H - padB + 20}" fill="#9ca3af" text-anchor="middle" font-family="Psionic Sans, sans-serif" font-size="11">${escapeXml(tickLabel)}</text>`
    )
  }

  // Axes border
  svg.push(
    `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#4b5563" stroke-width="1.2"/>`,
    `<line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#4b5563" stroke-width="1.2"/>`,
    `<text x="${(padL + W - padR) / 2}" y="${H - 16}" fill="#d1d5db" text-anchor="middle" font-family="Psionic Sans, sans-serif" font-size="12">${report.xAxis === "latency" ? "Mean Agent Latency per Task (s, log scale)" : "Average Cost per Task (USD, log scale)"}</text>`,
    `<text x="20" y="${(padT + H - padB) / 2}" fill="#d1d5db" text-anchor="middle" font-family="Psionic Sans, sans-serif" font-size="12" transform="rotate(-90 20 ${(padT + H - padB) / 2})">Pass@1 (%)</text>`
  )

  // Pareto frontier polyline
  if (report.frontier.length >= 2) {
    const polyPts = report.frontier
      .map((p) => `${mapX(p.xValue).toFixed(1)},${mapY(p.passAt1).toFixed(1)}`)
      .join(" ")
    svg.push(
      `<polyline points="${polyPts}" fill="none" stroke="#34d399" stroke-width="2.2" stroke-linejoin="round"/>`
    )
  }

  // Points + Wilson CI whiskers + labels
  for (let idx = 0; idx < report.points.length; idx += 1) {
    const p = report.points[idx]!
    const cx = mapX(p.xValue)
    const cy = mapY(p.passAt1)
    const yLow = mapY(p.wilsonCi95.low)
    const yHigh = mapY(p.wilsonCi95.high)
    const stroke = p.isParetoOptimal ? "#34d399" : "#6b7280"
    const fill = p.isParetoOptimal ? "#34d399" : "#000000"
    svg.push(
      `<line x1="${cx.toFixed(1)}" y1="${yLow.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yHigh.toFixed(1)}" stroke="${stroke}" stroke-width="1" stroke-opacity="0.55"/>`,
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${p.isParetoOptimal ? 5.5 : 4.5}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`
    )
    const dy = idx % 2 === 0 ? -10 : 16
    const anchor = cx > W - padR - 140 ? "end" : "start"
    const dx = anchor === "end" ? -9 : 9
    svg.push(
      `<text x="${(cx + dx).toFixed(1)}" y="${(cy + dy).toFixed(1)}" fill="${p.isParetoOptimal ? "#f9fafb" : "#9ca3af"}" text-anchor="${anchor}" font-family="Psionic Sans, sans-serif" font-size="11">${escapeXml(p.label)} (${(p.passAt1 * 100).toFixed(0)}%)</text>`
    )
  }

  svg.push("</svg>")
  return `${svg.join("\n")}\n`
}
