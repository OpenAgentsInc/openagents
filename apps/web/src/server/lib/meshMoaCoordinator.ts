/**
 * Mode S3 High-RTT WAN Parallel Fan-Out (`model: "mesh-moa"` / `@moa`) Coordinator
 * (`OO-11` / `OpenAgentsInc/psionic#1242`).
 *
 * Mirrors `#authority` `hsm_arbitrate_moa` (`psionic/lib/mesh/hybrid-split-moa.coax`):
 * - Fans out whole-request turns concurrently across `N = 3..6` independent `PLANE_3`
 *   `Mode S1` Pylons (`RTT >= 80 ms` WAN welcome — `0` inter-token WAN hops!).
 * - Runs deterministic `<tool_call>` / `<exec_call>` / normalized-consensus arbitration:
 *   - Short-circuits immediately (`arbiter=consensus`) when `>= floor(N/2) + 1` valid
 *     candidates agree and pass deterministic checks (`0` reducer calls!).
 *   - Escalates conflicts (`arbiter=reducer`) to a hedged reducer pair (Cloud TPU
 *     `PLANE_2` when permitted by Zero Downgrade Law, or top-XP compliant Pylon /
 *     `PLANE_1` TEE) using Effect structured-concurrency racing.
 */
import { Clock, Data, Duration, Effect, Stream } from "effect"
import type {
  DispatchSwarmCandidateFn,
  ParsedInferenceUsage,
  SelectedFleetCandidate
} from "./inferenceUpstreamDispatch.ts"

export const MOA_MIN_FANOUT = 2
export const MOA_DEFAULT_FANOUT = 3
export const MOA_MAX_FANOUT = 6
export const MOA_DEFAULT_HEDGE_DELAY_MS = 180

export class MeshMoaError extends Data.TaggedError("MeshMoaError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export interface MoaCandidateVerification {
  readonly execExactOk: boolean
  readonly toolSchemaValid: boolean
  readonly normalizedKey: string
}

export interface MoaCandidateOutcome {
  readonly index: number
  readonly candidate: SelectedFleetCandidate
  readonly valid: boolean
  readonly content: string
  readonly toolCalls: ReadonlyArray<unknown>
  readonly finishReason: string
  readonly usage: ParsedInferenceUsage | null
  readonly latencyMs: number
  readonly execExactOk: boolean
  readonly toolSchemaValid: boolean
  readonly clusterId: number
  readonly pylonXpLevel: number
  readonly rawChoice: Record<string, unknown> | null
}

export type MoaArbiterVerdict =
  | "bad_input"
  | "short_circuit_winner"
  | "escalate_reducer"
  | "refuse_no_valid"

export interface MoaArbitrationDecision {
  readonly verdict: MoaArbiterVerdict
  readonly quorum: number
  readonly winnerIndex: number
  readonly agreeCount: number
  readonly reducerPrimaryIndex: number
  readonly reducerHedgeIndex: number
}

export type MoaExecVerifierFn = (input: {
  readonly content: string
  readonly execCalls: ReadonlyArray<string>
}) => boolean

export interface ExecuteMeshMoaInput {
  readonly fanoutCandidates: ReadonlyArray<SelectedFleetCandidate>
  readonly reducerCandidates: ReadonlyArray<SelectedFleetCandidate>
  readonly upstreamBody: Readonly<Record<string, unknown>>
  readonly modelId: string
  readonly stream: boolean
  readonly fanoutCount?: number | undefined
  readonly hedgeDelayMs?: number | undefined
  readonly fetchImpl: typeof fetch
  readonly signal: AbortSignal
  readonly cacheSalt: string
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
  readonly execVerifier?: MoaExecVerifierFn | undefined
}

export interface MeshMoaExecutionResult {
  readonly arbiter: "consensus" | "reducer"
  readonly fanoutCount: number
  readonly agreeCount: number
  readonly quorum: number
  readonly winnerBackendId: string
  readonly reducerBackendId: string | null
  readonly servedTier: SelectedFleetCandidate["servedTier"]
  readonly teeHeaderValue: string | null
  readonly content: string
  readonly toolCalls: ReadonlyArray<unknown>
  readonly finishReason: string
  readonly usage: ParsedInferenceUsage | null
  readonly elapsedMs: number
  readonly candidateLatenciesMs: ReadonlyArray<number>
  readonly model: string
}

const extractTaggedBlocks = (text: string, tag: string): ReadonlyArray<string> => {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const blocks: Array<string> = []
  let cursor = 0
  while (cursor < text.length) {
    const start = text.indexOf(open, cursor)
    if (start === -1) break
    const bodyStart = start + open.length
    const end = text.indexOf(close, bodyStart)
    if (end === -1) {
      blocks.push("__UNCLOSED__")
      break
    }
    blocks.push(text.slice(bodyStart, end).trim())
    cursor = end + close.length
  }
  return blocks
}

const validateJsonToolCallPayload = (raw: string): boolean => {
  if (raw === "__UNCLOSED__" || raw.length === 0) return false
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false
    const rec = parsed as Record<string, unknown>
    const name = rec["name"]
    if (typeof name !== "string" || name.trim().length === 0) return false
    if (rec["arguments"] !== undefined) {
      const args = rec["arguments"]
      if (typeof args === "string") {
        const parsedArgs: unknown = JSON.parse(args)
        if (typeof parsedArgs !== "object" || parsedArgs === null || Array.isArray(parsedArgs)) {
          return false
        }
      } else if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

const validateOpenAiToolCalls = (toolCalls: ReadonlyArray<unknown>): boolean => {
  for (const tc of toolCalls) {
    if (typeof tc !== "object" || tc === null || Array.isArray(tc)) return false
    const rec = tc as Record<string, unknown>
    const fn = rec["function"]
    if (typeof fn !== "object" || fn === null || Array.isArray(fn)) return false
    const fnRec = fn as Record<string, unknown>
    if (typeof fnRec["name"] !== "string" || fnRec["name"].trim().length === 0) return false
    const args = fnRec["arguments"]
    if (typeof args === "string" && args.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(args)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false
      } catch {
        return false
      }
    }
  }
  return true
}

const canonicalizeJsonValue = (val: unknown): string => {
  if (val === null || typeof val !== "object") return JSON.stringify(val)
  if (Array.isArray(val)) return `[${val.map(canonicalizeJsonValue).join(",")}]`
  const rec = val as Record<string, unknown>
  const keys = Object.keys(rec).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJsonValue(rec[k])}`).join(",")}}`
}

export const normalizeMoaAnswerForConsensus = (
  content: string,
  toolCalls: ReadonlyArray<unknown>
): string => {
  const normalizedText = content
    .trim()
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/g, "")
    .toLowerCase()
  if (toolCalls.length === 0) return normalizedText
  const canonicalTools = toolCalls.map(canonicalizeJsonValue).join("|")
  return `${normalizedText}::tools=${canonicalTools}`
}

export const verifyMoaCandidate = (input: {
  readonly content: string
  readonly toolCalls: ReadonlyArray<unknown>
  readonly execVerifier?: MoaExecVerifierFn | undefined
}): MoaCandidateVerification => {
  const toolBlocks = extractTaggedBlocks(input.content, "tool_call")
  const execBlocks = extractTaggedBlocks(input.content, "exec_call")

  let toolSchemaValid = validateOpenAiToolCalls(input.toolCalls)
  if (toolSchemaValid) {
    for (const blk of toolBlocks) {
      if (!validateJsonToolCallPayload(blk)) {
        toolSchemaValid = false
        break
      }
    }
  }

  let execExactOk = true
  for (const blk of execBlocks) {
    if (blk === "__UNCLOSED__" || blk.length === 0) {
      execExactOk = false
      break
    }
  }
  if (execExactOk && input.execVerifier !== undefined) {
    execExactOk = input.execVerifier({ content: input.content, execCalls: execBlocks })
  }

  return {
    execExactOk,
    toolSchemaValid,
    normalizedKey: normalizeMoaAnswerForConsensus(input.content, input.toolCalls)
  }
}

/**
 * Pure `#authority` mirror of `hsm_moa_candidate_score`
 * (`psionic/lib/mesh/hybrid-split-moa.coax`).
 */
export const scoreMoaCandidate = (input: {
  readonly valid: boolean
  readonly execExactOk: boolean
  readonly toolSchemaValid: boolean
  readonly pylonXpLevel: number
}): number => {
  if (!input.valid) return 0
  const xp = Math.max(0, Math.min(10, Math.trunc(input.pylonXpLevel)))
  let s = 1_000 + xp * 4
  if (input.execExactOk) s += 400
  if (input.toolSchemaValid) s += 200
  return s
}

/**
 * Pure `#authority` mirror of `hsm_arbitrate_moa`
 * (`psionic/lib/mesh/hybrid-split-moa.coax`).
 */
export const arbitrateMoaCandidates = (
  candidates: ReadonlyArray<{
    readonly valid: boolean
    readonly execExactOk: boolean
    readonly toolSchemaValid: boolean
    readonly clusterId: number
    readonly pylonXpLevel: number
  }>
): MoaArbitrationDecision => {
  const n = candidates.length
  if (n < 2 || n > 8) {
    return {
      verdict: "bad_input",
      quorum: 0,
      winnerIndex: -1,
      agreeCount: 0,
      reducerPrimaryIndex: -1,
      reducerHedgeIndex: -1
    }
  }
  for (const c of candidates) {
    if (c.clusterId < 0) {
      return {
        verdict: "bad_input",
        quorum: 0,
        winnerIndex: -1,
        agreeCount: 0,
        reducerPrimaryIndex: -1,
        reducerHedgeIndex: -1
      }
    }
  }

  const quorum = Math.floor(n / 2) + 1
  let bestClusterCount = 0
  let bestWinner = -1
  let bestWinnerXp = -1

  for (let i = 0; i < n; i++) {
    const ci = candidates[i]!
    if (!ci.valid || !ci.execExactOk || !ci.toolSchemaValid) continue
    let cnt = 0
    for (let j = 0; j < n; j++) {
      const cj = candidates[j]!
      if (cj.valid && cj.execExactOk && cj.toolSchemaValid && cj.clusterId === ci.clusterId) {
        cnt += 1
      }
    }
    if (cnt > bestClusterCount || (cnt === bestClusterCount && ci.pylonXpLevel > bestWinnerXp)) {
      bestClusterCount = cnt
      bestWinner = i
      bestWinnerXp = ci.pylonXpLevel
    }
  }

  if (bestClusterCount >= quorum && bestWinner >= 0) {
    return {
      verdict: "short_circuit_winner",
      quorum,
      winnerIndex: bestWinner,
      agreeCount: bestClusterCount,
      reducerPrimaryIndex: -1,
      reducerHedgeIndex: -1
    }
  }

  let p1 = -1
  let s1 = -1
  let p2 = -1
  let s2 = -1
  for (let i = 0; i < n; i++) {
    const ci = candidates[i]!
    if (!ci.valid) continue
    const sc = scoreMoaCandidate({
      valid: true,
      execExactOk: ci.execExactOk,
      toolSchemaValid: ci.toolSchemaValid,
      pylonXpLevel: ci.pylonXpLevel
    })
    if (sc > s1) {
      p2 = p1
      s2 = s1
      p1 = i
      s1 = sc
    } else if (sc > s2) {
      p2 = i
      s2 = sc
    }
  }

  if (p1 < 0) {
    return {
      verdict: "refuse_no_valid",
      quorum,
      winnerIndex: -1,
      agreeCount: bestClusterCount,
      reducerPrimaryIndex: -1,
      reducerHedgeIndex: -1
    }
  }

  return {
    verdict: "escalate_reducer",
    quorum,
    winnerIndex: -1,
    agreeCount: bestClusterCount,
    reducerPrimaryIndex: p1,
    reducerHedgeIndex: p2
  }
}

const parseCompletionJson = (
  rawText: string
): {
  readonly ok: boolean
  readonly content: string
  readonly toolCalls: ReadonlyArray<unknown>
  readonly finishReason: string
  readonly usage: ParsedInferenceUsage | null
  readonly rawChoice: Record<string, unknown> | null
} => {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        content: "",
        toolCalls: [],
        finishReason: "error",
        usage: null,
        rawChoice: null
      }
    }
    const rec = parsed as Record<string, unknown>
    const choices = Array.isArray(rec["choices"]) ? rec["choices"] : []
    const first =
      choices.length > 0 &&
      typeof choices[0] === "object" &&
      choices[0] !== null &&
      !Array.isArray(choices[0])
        ? (choices[0] as Record<string, unknown>)
        : null
    if (!first) {
      return {
        ok: false,
        content: "",
        toolCalls: [],
        finishReason: "error",
        usage: null,
        rawChoice: null
      }
    }
    const msg =
      typeof first["message"] === "object" &&
      first["message"] !== null &&
      !Array.isArray(first["message"])
        ? (first["message"] as Record<string, unknown>)
        : null
    const content = typeof msg?.["content"] === "string" ? msg["content"] : ""
    const toolCalls = Array.isArray(msg?.["tool_calls"]) ? msg["tool_calls"] : []
    const finishReason =
      typeof first["finish_reason"] === "string" ? first["finish_reason"] : "stop"

    let usage: ParsedInferenceUsage | null = null
    if (
      typeof rec["usage"] === "object" &&
      rec["usage"] !== null &&
      !Array.isArray(rec["usage"])
    ) {
      const uRec = rec["usage"] as Record<string, unknown>
      const inputTokens =
        typeof uRec["prompt_tokens"] === "number" && Number.isFinite(uRec["prompt_tokens"])
          ? Math.max(0, Math.trunc(uRec["prompt_tokens"]))
          : 0
      const outputTokens =
        typeof uRec["completion_tokens"] === "number" &&
        Number.isFinite(uRec["completion_tokens"])
          ? Math.max(0, Math.trunc(uRec["completion_tokens"]))
          : 0
      const details =
        typeof uRec["prompt_tokens_details"] === "object" &&
        uRec["prompt_tokens_details"] !== null &&
        !Array.isArray(uRec["prompt_tokens_details"])
          ? (uRec["prompt_tokens_details"] as Record<string, unknown>)
          : null
      const cachedInputTokens =
        typeof details?.["cached_tokens"] === "number" &&
        Number.isFinite(details["cached_tokens"])
          ? Math.max(0, Math.trunc(details["cached_tokens"]))
          : 0
      usage = { inputTokens, outputTokens, cachedInputTokens }
    }

    const ok = content.trim().length > 0 || toolCalls.length > 0
    return { ok, content, toolCalls, finishReason, usage, rawChoice: first }
  } catch {
    return {
      ok: false,
      content: "",
      toolCalls: [],
      finishReason: "error",
      usage: null,
      rawChoice: null
    }
  }
}

const dispatchSingleCandidateEffect = (input: {
  readonly candidate: SelectedFleetCandidate
  readonly bodyText: string
  readonly fetchImpl: typeof fetch
  readonly signal: AbortSignal
  readonly cacheSalt: string
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly dispatchSwarmCandidate?: DispatchSwarmCandidateFn | undefined
}): Effect.Effect<{ readonly ok: boolean; readonly text: string; readonly latencyMs: number }> =>
  Effect.gen(function*() {
    const startMs = yield* Clock.currentTimeMillis
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-psionic-cache-salt": input.cacheSalt,
      ...(input.extraHeaders ?? {}),
      ...(input.candidate.backend.token.length > 0
        ? { authorization: `Bearer ${input.candidate.backend.token}` }
        : {})
    }
    const response = yield* Effect.tryPromise({
      try: () =>
        input.candidate.plane === 3 && input.dispatchSwarmCandidate !== undefined
          ? input.dispatchSwarmCandidate(input.candidate, {
              url: input.candidate.backend.chatCompletionsUrl,
              method: "POST",
              headers,
              bodyText: input.bodyText,
              signal: input.signal,
              cacheSalt: input.cacheSalt,
              fetchImpl: input.fetchImpl
            })
          : input.fetchImpl(input.candidate.backend.chatCompletionsUrl, {
              method: "POST",
              headers,
              body: input.bodyText,
              signal: input.signal
            }),
      catch: () => "fetch_failed" as const
    }).pipe(Effect.option)

    const endMs = yield* Clock.currentTimeMillis
    const latencyMs = Math.max(0, endMs - startMs)
    if (response._tag === "None" || !response.value.ok) {
      return { ok: false, text: "", latencyMs }
    }
    const text = yield* Effect.tryPromise({
      try: () => response.value.text(),
      catch: () => "read_failed" as const
    }).pipe(Effect.orElseSucceed(() => ""))
    return { ok: text.length > 0, text, latencyMs }
  })

const buildReducerPromptBody = (
  originalBody: Readonly<Record<string, unknown>>,
  outcomes: ReadonlyArray<MoaCandidateOutcome>
): Record<string, unknown> => {
  const validLines = outcomes
    .filter((o) => o.valid)
    .map(
      (o, idx) =>
        `Candidate ${idx + 1} (pylon=${o.candidate.backend.id}, xp=${o.pylonXpLevel}, exec_ok=${o.execExactOk}, tool_schema_ok=${o.toolSchemaValid}):\n${o.content}`
    )
    .join("\n\n---\n\n")

  const origMessages = Array.isArray(originalBody["messages"]) ? originalBody["messages"] : []
  const synthMessages = [
    ...origMessages,
    {
      role: "user",
      content: `Synthesize the single most accurate final answer from these ${outcomes.filter((o) => o.valid).length} independent Pylon candidates. Resolve conflicts concisely and return only the final answer:\n\n${validLines}`
    }
  ]

  const out: Record<string, unknown> = {
    ...originalBody,
    messages: synthMessages,
    stream: false
  }
  delete out["stream_options"]
  return out
}

const sumUsage = (
  items: ReadonlyArray<ParsedInferenceUsage | null>
): ParsedInferenceUsage | null => {
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  let reasoningTokens = 0
  let any = false
  for (const u of items) {
    if (!u) continue
    any = true
    inputTokens += u.inputTokens
    outputTokens += u.outputTokens
    cachedInputTokens += u.cachedInputTokens
    reasoningTokens += u.reasoningTokens ?? 0
  }
  return any ? { inputTokens, outputTokens, cachedInputTokens, reasoningTokens } : null
}

/**
 * Executes a full Mode S3 `mesh-moa` turn:
 * 1. Concurrently fans out whole-request completions across `N` independent `Mode S1` Pylons
 *    (`0` sequential per-token WAN stalls!).
 * 2. Runs deterministic `<tool_call>` / `<exec_call>` / exact-consensus arbitration.
 * 3. Short-circuits on quorum agreement without calling the reducer; escalates conflicts
 *    to a hedged reducer pair via Effect structured concurrency (`Effect.race`).
 */
export const executeMeshMoaTurnEffect = Effect.fn("MeshMoa.executeTurn")(function*(
  input: ExecuteMeshMoaInput
) {
  const startedMs = yield* Clock.currentTimeMillis
  const desiredFanout = Math.max(
    MOA_MIN_FANOUT,
    Math.min(MOA_MAX_FANOUT, Math.trunc(input.fanoutCount ?? MOA_DEFAULT_FANOUT))
  )

  // Deduplicate distinct Pylons for parallel fan-out
  const seenIds = new Set<string>()
  const targets: Array<SelectedFleetCandidate> = []
  for (const c of input.fanoutCandidates) {
    if (seenIds.has(c.backend.id)) continue
    seenIds.add(c.backend.id)
    targets.push(c)
    if (targets.length >= desiredFanout) break
  }

  if (targets.length < MOA_MIN_FANOUT) {
    return yield* new MeshMoaError({
      status: 503,
      code: "mesh_moa_insufficient_pylons",
      message: `Mode S3 mesh-moa requires at least ${MOA_MIN_FANOUT} distinct Mode S1 Pylons (found ${targets.length}).`
    })
  }

  const fanoutBody: Record<string, unknown> = {
    ...input.upstreamBody,
    stream: false
  }
  delete fanoutBody["stream_options"]
  const fanoutBodyText = JSON.stringify(fanoutBody)

  // Parallel whole-request fan-out across N Mode S1 Pylons (0 inter-token WAN hops!)
  const rawResponses = yield* Effect.all(
    targets.map((candidate) =>
      dispatchSingleCandidateEffect({
        candidate,
        bodyText: fanoutBodyText,
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        cacheSalt: input.cacheSalt,
        extraHeaders: input.extraHeaders,
        dispatchSwarmCandidate: input.dispatchSwarmCandidate
      })
    ),
    { concurrency: "unbounded" }
  )

  const clusterIds = new Map<string, number>()
  let nextClusterId = 1

  const outcomes: Array<MoaCandidateOutcome> = targets.map((candidate, index) => {
    const raw = rawResponses[index]!
    const parsed = raw.ok
      ? parseCompletionJson(raw.text)
      : {
          ok: false,
          content: "",
          toolCalls: [],
          finishReason: "error",
          usage: null,
          rawChoice: null
        }
    const verified = parsed.ok
      ? verifyMoaCandidate({
          content: parsed.content,
          toolCalls: parsed.toolCalls,
          execVerifier: input.execVerifier
        })
      : { execExactOk: false, toolSchemaValid: false, normalizedKey: "" }
    let clusterId = 0
    if (parsed.ok) {
      const existing = clusterIds.get(verified.normalizedKey)
      if (existing !== undefined) {
        clusterId = existing
      } else {
        clusterId = nextClusterId
        nextClusterId += 1
        clusterIds.set(verified.normalizedKey, clusterId)
      }
    }
    return {
      index,
      candidate,
      valid: parsed.ok,
      content: parsed.content,
      toolCalls: parsed.toolCalls,
      finishReason: parsed.finishReason,
      usage: parsed.usage,
      latencyMs: raw.latencyMs,
      execExactOk: verified.execExactOk,
      toolSchemaValid: verified.toolSchemaValid,
      clusterId,
      pylonXpLevel: candidate.backend.pylonMeta?.pylonXpLevel ?? 0,
      rawChoice: parsed.rawChoice
    }
  })

  const decision = arbitrateMoaCandidates(outcomes)
  if (decision.verdict === "refuse_no_valid" || decision.verdict === "bad_input") {
    return yield* new MeshMoaError({
      status: 502,
      code: "mesh_moa_all_candidates_failed",
      message: "All Mode S3 mesh-moa fan-out Pylons failed to produce a valid completion."
    })
  }

  // Short-circuit consensus: skip reducer completely!
  if (decision.verdict === "short_circuit_winner" && decision.winnerIndex >= 0) {
    const winner = outcomes[decision.winnerIndex]!
    const finishedMs = yield* Clock.currentTimeMillis
    return {
      arbiter: "consensus" as const,
      fanoutCount: targets.length,
      agreeCount: decision.agreeCount,
      quorum: decision.quorum,
      winnerBackendId: winner.candidate.backend.id,
      reducerBackendId: null,
      servedTier: winner.candidate.servedTier,
      teeHeaderValue: winner.candidate.teeHeaderValue,
      content: winner.content,
      toolCalls: winner.toolCalls,
      finishReason: winner.finishReason,
      usage: sumUsage(outcomes.map((o) => o.usage)),
      elapsedMs: Math.max(0, finishedMs - startedMs),
      candidateLatenciesMs: outcomes.map((o) => o.latencyMs),
      model: input.modelId
    } satisfies MeshMoaExecutionResult
  }

  // Conflict escalation: dispatch to hedged reducer pair (Cloud TPU PLANE_2 or top-XP Pylons)
  const fallbackReducers: Array<SelectedFleetCandidate> = []
  if (decision.reducerPrimaryIndex >= 0) {
    fallbackReducers.push(outcomes[decision.reducerPrimaryIndex]!.candidate)
  }
  if (decision.reducerHedgeIndex >= 0) {
    fallbackReducers.push(outcomes[decision.reducerHedgeIndex]!.candidate)
  }
  const reducerPool =
    input.reducerCandidates.length > 0 ? input.reducerCandidates : fallbackReducers
  const primaryReducer = reducerPool[0]!
  const hedgeReducer = reducerPool.length > 1 ? reducerPool[1]! : null
  const reducerBodyText = JSON.stringify(buildReducerPromptBody(input.upstreamBody, outcomes))
  const hedgeDelayMs = Math.max(0, Math.trunc(input.hedgeDelayMs ?? MOA_DEFAULT_HEDGE_DELAY_MS))

  const runReducer = (target: SelectedFleetCandidate) =>
    Effect.gen(function*() {
      const res = yield* dispatchSingleCandidateEffect({
        candidate: target,
        bodyText: reducerBodyText,
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        cacheSalt: input.cacheSalt,
        extraHeaders: input.extraHeaders,
        dispatchSwarmCandidate: input.dispatchSwarmCandidate
      })
      if (!res.ok) {
        return yield* new MeshMoaError({
          status: 502,
          code: "mesh_moa_reducer_failed",
          message: `Reducer "${target.backend.id}" returned empty or error response.`
        })
      }
      const parsed = parseCompletionJson(res.text)
      if (!parsed.ok) {
        return yield* new MeshMoaError({
          status: 502,
          code: "mesh_moa_reducer_invalid",
          message: `Reducer "${target.backend.id}" returned unparseable completion.`
        })
      }
      return { target, parsed }
    })

  const reducerOutcome =
    hedgeReducer !== null
      ? yield* Effect.race(
          runReducer(primaryReducer),
          Effect.sleep(Duration.millis(hedgeDelayMs)).pipe(
            Effect.andThen(runReducer(hedgeReducer))
          )
        ).pipe(Effect.option)
      : yield* runReducer(primaryReducer).pipe(Effect.option)

  const finishedMs = yield* Clock.currentTimeMillis
  if (reducerOutcome._tag === "Some") {
    const { target, parsed } = reducerOutcome.value
    return {
      arbiter: "reducer" as const,
      fanoutCount: targets.length,
      agreeCount: decision.agreeCount,
      quorum: decision.quorum,
      winnerBackendId: target.backend.id,
      reducerBackendId: target.backend.id,
      servedTier: target.servedTier,
      teeHeaderValue: target.teeHeaderValue,
      content: parsed.content,
      toolCalls: parsed.toolCalls,
      finishReason: parsed.finishReason,
      usage: sumUsage([...outcomes.map((o) => o.usage), parsed.usage]),
      elapsedMs: Math.max(0, finishedMs - startedMs),
      candidateLatenciesMs: outcomes.map((o) => o.latencyMs),
      model: input.modelId
    } satisfies MeshMoaExecutionResult
  }

  // If both hedged reducers failed, return the highest-scored valid candidate rather than dropping the turn
  const bestFallback = outcomes[decision.reducerPrimaryIndex]!
  return {
    arbiter: "reducer" as const,
    fanoutCount: targets.length,
    agreeCount: decision.agreeCount,
    quorum: decision.quorum,
    winnerBackendId: bestFallback.candidate.backend.id,
    reducerBackendId: null,
    servedTier: bestFallback.candidate.servedTier,
    teeHeaderValue: bestFallback.candidate.teeHeaderValue,
    content: bestFallback.content,
    toolCalls: bestFallback.toolCalls,
    finishReason: bestFallback.finishReason,
    usage: sumUsage(outcomes.map((o) => o.usage)),
    elapsedMs: Math.max(0, finishedMs - startedMs),
    candidateLatenciesMs: outcomes.map((o) => o.latencyMs),
    model: input.modelId
  } satisfies MeshMoaExecutionResult
})

export const formatMoaOaTimingHeader = (input: {
  readonly baseTimingHeader: string
  readonly fanoutCount: number
  readonly arbiter: "consensus" | "reducer"
}): string => {
  const suffix = `mode=mesh-moa,fanout=${Math.max(1, Math.trunc(input.fanoutCount))},arbiter=${input.arbiter}`
  return input.baseTimingHeader.length > 0 ? `${input.baseTimingHeader},${suffix}` : suffix
}

export const buildMoaCompletionJsonPayload = (
  result: MeshMoaExecutionResult,
  completionId: string
): Record<string, unknown> => ({
  id: completionId,
  object: "chat.completion",
  model: result.model,
  choices: [
    {
      index: 0,
      message: {
        role: "assistant",
        content: result.content,
        ...(result.toolCalls.length > 0 ? { tool_calls: result.toolCalls } : {})
      },
      finish_reason: result.finishReason
    }
  ],
  ...(result.usage !== null
    ? {
        usage: {
          prompt_tokens: result.usage.inputTokens,
          completion_tokens: result.usage.outputTokens,
          total_tokens: result.usage.inputTokens + result.usage.outputTokens,
          prompt_tokens_details: { cached_tokens: result.usage.cachedInputTokens }
        }
      }
    : {}),
  mesh_moa: {
    arbiter: result.arbiter,
    fanout: result.fanoutCount,
    agree_count: result.agreeCount,
    quorum: result.quorum,
    winner_backend: result.winnerBackendId,
    ...(result.reducerBackendId !== null ? { reducer_backend: result.reducerBackendId } : {})
  }
})

export const buildMoaSseByteStream = (input: {
  readonly result: MeshMoaExecutionResult
  readonly completionId: string
  readonly timingHeader: string
}): Stream.Stream<Uint8Array> => {
  const encoder = new TextEncoder()
  const deltaPayload = JSON.stringify({
    id: input.completionId,
    object: "chat.completion.chunk",
    model: input.result.model,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: input.result.content,
          ...(input.result.toolCalls.length > 0 ? { tool_calls: input.result.toolCalls } : {})
        },
        finish_reason: null
      }
    ]
  })
  const finalPayload = JSON.stringify({
    id: input.completionId,
    object: "chat.completion.chunk",
    model: input.result.model,
    choices: [{ index: 0, delta: {}, finish_reason: input.result.finishReason }],
    ...(input.result.usage !== null
      ? {
          usage: {
            prompt_tokens: input.result.usage.inputTokens,
            completion_tokens: input.result.usage.outputTokens,
            total_tokens: input.result.usage.inputTokens + input.result.usage.outputTokens,
            prompt_tokens_details: { cached_tokens: input.result.usage.cachedInputTokens }
          }
        }
      : {})
  })
  const chunks = [
    encoder.encode(`data: ${deltaPayload}\n\n`),
    encoder.encode(`data: ${finalPayload}\n\n`),
    encoder.encode(`: oa-timing ${input.timingHeader}\n\n`),
    encoder.encode("data: [DONE]\n\n")
  ]
  return Stream.fromIterable(chunks)
}
