// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 OpenCode plugin for default keyless websearch failover)
/**
 * OpenAgents Resilient Web Search Effect Plugin for OpenCode v2 (`openagents.websearch`).
 *
 * OpenCode v2 ships five keyless web search providers (`exa`, `parallel`, `tavily`,
 * `tinyfish`, `firecrawl`), but leaves `websearch` unselected by default. Without a
 * default selection, every `websearch` tool call throws `WebSearch.ProviderRequired`,
 * opens an interactive `forms.ask` prompt ("Allow OpenCode to search the web...") with
 * a 1-minute timeout, and fails with `"Web search cancelled"` in hosts that do not
 * surface that modal.
 *
 * This plugin registers the `"openagents"` auto-failover provider and sets it as the
 * fallback default only when `editor.default.get() === undefined` — so explicit user
 * configuration (`websearch: false` or `websearch: { provider: "..." }`) in OpenCode's
 * post-plugin `ConfigWebSearchPlugin` always takes precedence.
 *
 * On each query, it prioritizes any provider with an explicit API key env var, then
 * falls back across healthy built-in keyless providers ordered by latency, with strict
 * per-attempt and total time budgets and automatic failure cooldowns.
 */
import { Plugin } from "./engine/pluginContract.ts"
import { WebSearch } from "./engine/pluginContract.ts"
import { Data, Duration, Effect } from "effect"

export class WebSearchError extends Data.TaggedError("WebSearchError")<{
  readonly message: string
}> {}

export const OPENAGENTS_WEBSEARCH_PLUGIN_ID = "openagents.websearch"
export const OPENAGENTS_WEBSEARCH_PROVIDER_ID = "openagents"

export const DEFAULT_WEBSEARCH_PREFERRED_ORDER: ReadonlyArray<string> = [
  "exa",
  "parallel",
  "tavily",
  "tinyfish",
  "firecrawl"
]

export const WEBSEARCH_PROVIDER_ENV_KEYS: Readonly<Record<string, string>> = {
  exa: "EXA_API_KEY",
  parallel: "PARALLEL_API_KEY",
  tavily: "TAVILY_API_KEY",
  tinyfish: "TINYFISH_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY"
}

export const DEFAULT_WEBSEARCH_ATTEMPT_TIMEOUT_MS = 8_000
export const DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS = 15_000
export const DEFAULT_WEBSEARCH_MAX_ATTEMPTS = 3
export const DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS = 5 * 60_000
export const DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS = 60_000
const MIN_RETRY_AFTER_MS = 5_000
const MAX_RETRY_AFTER_MS = 15 * 60_000
const MIN_REMAINING_BUDGET_MS = 250

export interface WebSearchPluginOptions {
  readonly preferredOrder?: ReadonlyArray<string> | undefined
  readonly attemptTimeoutMs?: number | undefined
  readonly totalBudgetMs?: number | undefined
  readonly maxAttempts?: number | undefined
  readonly quotaCooldownMs?: number | undefined
  readonly transientCooldownMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly now?: (() => number) | undefined
}

export interface WebSearchFailureClassification {
  readonly cooldownMs: number
  readonly reason: string
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null

const parseRetryAfterMs = (headerValue: unknown, nowMs: number): number | undefined => {
  if (typeof headerValue !== "string") return undefined
  const trimmed = headerValue.trim()
  if (trimmed.length === 0) return undefined
  const asNum = Number(trimmed)
  if (Number.isFinite(asNum) && asNum >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(asNum * 1_000)))
  }
  const parsedDate = Date.parse(trimmed)
  if (Number.isFinite(parsedDate)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, parsedDate - nowMs))
  }
  return undefined
}

const extractFailureDetails = (
  error: unknown
): {
  readonly status?: number | undefined
  readonly retryAfter?: string | undefined
  readonly tag?: string | undefined
  readonly message: string
} => {
  let current: unknown = error
  let status: number | undefined
  let retryAfter: string | undefined
  let tag: string | undefined
  let message = ""

  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    const rec = asRecord(current)
    if (!rec) {
      if (message.length === 0 && typeof current === "string" && current.trim().length > 0) {
        message = current.trim()
      }
      break
    }
    if (typeof rec["_tag"] === "string" && rec["_tag"].length > 0) {
      tag = rec["_tag"]
    }
    if (typeof rec["message"] === "string" && rec["message"].trim().length > 0) {
      message = rec["message"].trim()
    }
    const resp = asRecord(rec["response"])
    if (resp) {
      if (typeof resp["status"] === "number" && Number.isFinite(resp["status"])) {
        status = resp["status"]
      }
      const headers = asRecord(resp["headers"])
      if (headers) {
        const ra = headers["retry-after"] ?? headers["Retry-After"]
        if (typeof ra === "string" && ra.trim().length > 0) {
          retryAfter = ra.trim()
        }
      }
    }
    if ("cause" in rec && rec["cause"] !== current) {
      current = rec["cause"]
      continue
    }
    if ("error" in rec && rec["error"] !== current) {
      current = rec["error"]
      continue
    }
    break
  }

  if (message.length === 0) {
    message = error instanceof Error ? error.message : String(error ?? "Unknown web search error")
  }
  return { status, retryAfter, tag, message }
}

export const classifyWebSearchFailure = (
  error: unknown,
  nowMs: number,
  options?: {
    readonly quotaCooldownMs?: number | undefined
    readonly transientCooldownMs?: number | undefined
  }
): WebSearchFailureClassification => {
  const quotaMs = options?.quotaCooldownMs ?? DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS
  const transientMs = options?.transientCooldownMs ?? DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS
  const details = extractFailureDetails(error)

  if (details.status === 429) {
    const retryMs = parseRetryAfterMs(details.retryAfter, nowMs) ?? quotaMs
    return { cooldownMs: retryMs, reason: "rate_limited_429" }
  }
  if (
    details.status === 402 ||
    details.status === 432 ||
    details.status === 401 ||
    details.status === 403 ||
    details.tag === "WebSearchMcp.ToolError"
  ) {
    return {
      cooldownMs: quotaMs,
      reason: details.status !== undefined ? `http_${details.status}` : "mcp_tool_error"
    }
  }
  return {
    cooldownMs: transientMs,
    reason: details.status !== undefined ? `http_${details.status}` : details.message
  }
}

export const orderWebSearchCandidates = (
  providerIds: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  preferredOrder: ReadonlyArray<string> = DEFAULT_WEBSEARCH_PREFERRED_ORDER
): ReadonlyArray<string> => {
  const unique = new Set<string>()
  for (const raw of providerIds) {
    const clean = raw.trim()
    if (clean.length === 0 || clean === OPENAGENTS_WEBSEARCH_PROVIDER_ID) continue
    unique.add(clean)
  }

  const rankOf = (id: string): number => {
    const idx = preferredOrder.indexOf(id)
    return idx >= 0 ? idx : preferredOrder.length
  }

  const compareIds = (a: string, b: string): number => {
    const diff = rankOf(a) - rankOf(b)
    return diff !== 0 ? diff : a.localeCompare(b)
  }

  const configured: Array<string> = []
  const keyless: Array<string> = []
  for (const id of unique) {
    const envVar = WEBSEARCH_PROVIDER_ENV_KEYS[id]
    const rawKey = envVar ? env[envVar] : undefined
    if (typeof rawKey === "string" && rawKey.trim().length > 0) {
      configured.push(id)
    } else {
      keyless.push(id)
    }
  }

  configured.sort(compareIds)
  keyless.sort(compareIds)
  return [...configured, ...keyless]
}

export const createWebSearchPlugin = (
  options: WebSearchPluginOptions = {}
): Plugin.Plugin => {
  const preferredOrder = options.preferredOrder ?? DEFAULT_WEBSEARCH_PREFERRED_ORDER
  const attemptTimeoutMs = Math.max(
    500,
    Math.floor(options.attemptTimeoutMs ?? DEFAULT_WEBSEARCH_ATTEMPT_TIMEOUT_MS)
  )
  const totalBudgetMs = Math.max(
    attemptTimeoutMs,
    Math.floor(options.totalBudgetMs ?? DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS)
  )
  const maxAttempts = Math.max(
    1,
    Math.floor(options.maxAttempts ?? DEFAULT_WEBSEARCH_MAX_ATTEMPTS)
  )
  const quotaCooldownMs = Math.max(
    1_000,
    Math.floor(options.quotaCooldownMs ?? DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS)
  )
  const transientCooldownMs = Math.max(
    1_000,
    Math.floor(options.transientCooldownMs ?? DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS)
  )
  const getNow = options.now ?? (() => Date.now())

  return Plugin.define({
    id: OPENAGENTS_WEBSEARCH_PLUGIN_ID,
    effect: (ctx) =>
      Effect.gen(function* () {
        const cooldownUntilByProvider = new Map<string, number>()

        yield* ctx.websearch.transform((editor) => {
          editor.add({
            id: OPENAGENTS_WEBSEARCH_PROVIDER_ID,
            name: "OpenAgents",
            execute: (input) =>
              Effect.gen(function* () {
                const listed = yield* ctx.websearch.providers()
                const env = options.env ?? process.env
                const ordered = orderWebSearchCandidates(
                  listed.data.map((provider) => String(provider.id)),
                  env,
                  preferredOrder
                )
                if (ordered.length === 0) {
                  return yield* Effect.fail(
                    new WebSearchError({ message: "No web search providers are available." })
                  )
                }

                const startMs = getNow()
                for (const [id, until] of cooldownUntilByProvider.entries()) {
                  if (until <= startMs) {
                    cooldownUntilByProvider.delete(id)
                  }
                }

                const healthy: Array<string> = []
                const cooling: Array<{ readonly id: string; readonly until: number }> = []
                for (const id of ordered) {
                  const until = cooldownUntilByProvider.get(id)
                  if (until === undefined || until <= startMs) {
                    healthy.push(id)
                  } else {
                    cooling.push({ id, until })
                  }
                }
                cooling.sort((a, b) => a.until - b.until)

                const candidates = [
                  ...healthy,
                  ...cooling.map((entry) => entry.id)
                ].slice(0, maxAttempts)

                const deadlineMs = startMs + totalBudgetMs
                let lastFailure: unknown = new WebSearchError({
                  message: `Web search failed for "${input.query}".`
                })
                const attemptErrors: Array<string> = []

                for (const candidateId of candidates) {
                  const nowMs = getNow()
                  const remainingMs = deadlineMs - nowMs
                  if (remainingMs < MIN_REMAINING_BUDGET_MS) {
                    break
                  }
                  const timeoutMs = Math.min(attemptTimeoutMs, remainingMs)
                  const outcome = yield* ctx.websearch
                    .query({ query: input.query, providerID: WebSearch.ID.make(candidateId) })
                    .pipe(
                      Effect.timeoutOrElse({
                        duration: Duration.millis(timeoutMs),
                        orElse: () =>
                          Effect.fail(
                            new WebSearchError({
                              message: `Web search provider "${candidateId}" timed out after ${timeoutMs}ms`
                            })
                          )
                      }),
                      Effect.result
                    )

                  if (outcome._tag === "Success") {
                    cooldownUntilByProvider.delete(candidateId)
                    return outcome.success.data.results
                  }

                  const failureNowMs = getNow()
                  const classification = classifyWebSearchFailure(outcome.failure, failureNowMs, {
                    quotaCooldownMs,
                    transientCooldownMs
                  })
                  cooldownUntilByProvider.set(
                    candidateId,
                    failureNowMs + classification.cooldownMs
                  )
                  lastFailure = outcome.failure
                  attemptErrors.push(`${candidateId}: ${classification.reason}`)
                }

                if (attemptErrors.length > 1) {
                  return yield* Effect.fail(
                    new WebSearchError({
                      message: `Web search failed across ${attemptErrors.length} providers (${attemptErrors.join("; ")})`
                    })
                  )
                }
                return yield* Effect.fail(lastFailure)
              })
          })

          // Only set the fallback default if nothing earlier configured one; OpenCode's
          // `ConfigWebSearchPlugin` runs in the `post` phase so explicit user config
          // (`websearch: false` or `websearch: { provider: "..." }`) still wins.
          if (editor.default.get() === undefined) {
            editor.default.set(OPENAGENTS_WEBSEARCH_PROVIDER_ID)
          }
        })
      })
  })
}
