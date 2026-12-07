// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path opt-in Tier R2 Judgment classifier, #14452 Wave F5)
/**
 * Opt-In Layer 2.5 `Judgment` Micro-Classifier Adapter (`packages/agent/src/q/fastpath/r2Classifier.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §2.1 & §4).
 *
 * Strictly obeys the Four-Kind Step Algebra (`QA_ROLE_JUDGMENT`):
 * - Outputs ONLY `{ ruleId, confidenceBps }` (zero tool execution, zero prompt prose injection).
 * - Subject to `#authority` `q_fastpath_admit` with `QFP_R2_MIN_CONFIDENCE_BPS >= 9200`.
 * - Hard timeout `<= 400 ms` with automatic fail-open to Tier R3 when disabled or unavailable.
 */
import type { QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { Q_FASTPATH_R2_MIN_CONFIDENCE_BPS } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { normalizeFastPathPrompt } from "./normalizer.ts"

export interface QFastPathR2Prediction {
  readonly ruleId: string
  readonly confidenceBps: number
  readonly modelId: string
  readonly elapsedMs: number
}

export interface QFastPathR2Classifier {
  readonly modelId: string
  readonly classify: (
    prompt: string,
    candidateRules: ReadonlyArray<QFastPathRule>,
    timeoutMs: number
  ) => Promise<QFastPathR2Prediction | null>
}

export const R2_CLASSIFIER_MAX_TIMEOUT_MS = 400

/**
 * Lightweight lexical-prototype `Judgment` scorer (`Olmicro` / `Q-Inkling` compatible interface)
 * usable in offline/local tests or wired to a live local `Olmicro-275M-Agentic` / `Q-Inkling-103M`
 * `/v1/classify` endpoint when co-resident.
 */
export const createHttpOlmicroFastPathClassifier = (opts: {
  readonly baseUrl: string
  readonly modelId?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): QFastPathR2Classifier => {
  const modelId = opts.modelId ?? "olmicro-275m-agentic"
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  const endpoint = `${opts.baseUrl.replace(/\/+$/, "")}/v1/classify`

  return {
    modelId,
    classify: async (prompt, candidateRules, timeoutMs) => {
      if (candidateRules.length === 0) return null
      const t0 = performance.now()
      const boundedMs = Math.max(50, Math.min(R2_CLASSIFIER_MAX_TIMEOUT_MS, timeoutMs))
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), boundedMs)
      timer.unref?.()
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: modelId,
            role: "QA_ROLE_JUDGMENT",
            input: normalizeFastPathPrompt(prompt).normalizedText,
            labels: candidateRules.map((r) => ({ id: r.id, description: r.description }))
          }),
          signal: ac.signal
        })
        if (!res.ok) return null
        const body = (await res.json()) as {
          readonly label?: unknown
          readonly confidence?: unknown
          readonly confidenceBps?: unknown
        }
        const ruleId = typeof body.label === "string" ? body.label.trim() : ""
        if (!ruleId || !candidateRules.some((r) => r.id === ruleId)) return null
        const bps =
          typeof body.confidenceBps === "number" && Number.isFinite(body.confidenceBps)
            ? Math.round(body.confidenceBps)
            : typeof body.confidence === "number" && Number.isFinite(body.confidence)
              ? Math.round(body.confidence * 10_000)
              : 0
        if (bps < Q_FASTPATH_R2_MIN_CONFIDENCE_BPS || bps > 10_000) return null
        return {
          ruleId,
          confidenceBps: bps,
          modelId,
          elapsedMs: Math.max(0.1, performance.now() - t0)
        }
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
