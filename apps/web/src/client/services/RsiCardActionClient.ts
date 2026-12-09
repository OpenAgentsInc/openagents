/**
 * Direct `< 100 ms` Effect HTTP Client for Interactive RSI Cards & `ChatInfoSidebar` (`#14595`).
 *
 * Dispatches typed `/api/v1/invoke` mutations (`openagents.rsi.guard.configure_cutoff`,
 * `openagents.rsi.start`, `openagents.rsi.pause`, `openagents.rsi.resume`, and
 * `openagents.rsi.status`) through `ApiHttpClient` (`@openagentsinc/shared/effect-http-client.ts`)
 * with zero raw `fetch`, zero `Date.now()`, zero `console.*`, zero `JSON.parse`, and
 * USD-credits-only semantics.
 */
import { Clock, Data, Effect, Option, Schema } from "effect"
import {
  ApiHttpClient,
  defaultApiHttpBoundary
} from "@openagentsinc/shared/effect-http-client.ts"
import type { RsiChatInfoLoopSnapshot, RsiLoopStatus } from "@openagentsinc/ui/rsi"
import {
  extractRsiSnapshotFromInvokeResult,
  patchRsiClientLoopOverride
} from "../components/rsiSidebarBridge.ts"

export class RsiCardActionError extends Data.TaggedError("RsiCardActionError")<{
  readonly action: string
  readonly status: number
  readonly code: string
  readonly message: string
}> {}

export interface RsiCardActionRequestOptions {
  readonly scope?: "account" | "team" | "project" | undefined
  readonly scopeId?: string | undefined
  readonly conversationId?: string | undefined
  readonly baseSnapshot?: RsiChatInfoLoopSnapshot | null | undefined
}

export interface RsiCardActionResult {
  readonly loopId: string
  readonly action: string
  readonly status: RsiLoopStatus
  readonly monthlyCapUsdMicros: number
  readonly spentUsdMicros: number
  readonly snapshot: RsiChatInfoLoopSnapshot | null
  readonly latencyMs: number
  readonly rawResult: Readonly<Record<string, unknown>>
}

const InvokeResponseEnvelopeSchema = Schema.Struct({
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown)
})

const InvokeResponseFromJson = Schema.fromJsonString(InvokeResponseEnvelopeSchema)
const decodeInvokeJsonOption = Schema.decodeUnknownOption(InvokeResponseFromJson)

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const strProp = (obj: Readonly<Record<string, unknown>>, ...keys: ReadonlyArray<string>): string | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

const numProp = (obj: Readonly<Record<string, unknown>>, ...keys: ReadonlyArray<string>): number | undefined => {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === "number" && Number.isFinite(v)) return v
  }
  return undefined
}

const executeInvokeHttp = (
  action: string,
  bodyObj: Readonly<Record<string, unknown>>
): Effect.Effect<{ readonly status: number; readonly text: string }, RsiCardActionError> =>
  Effect.gen(function* () {
    const clientOpt = yield* Effect.serviceOption(ApiHttpClient)
    if (Option.isSome(clientOpt)) {
      const resp = yield* clientOpt.value
        .request({
          method: "POST",
          url: "/api/v1/invoke",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          jsonBody: bodyObj,
          timeoutMs: 10_000,
          retries: 0
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new RsiCardActionError({
                action,
                status: err.status ?? 0,
                code: "transport_error",
                message: err.message
              })
          )
        )
      return { status: resp.status, text: resp.text }
    }

    const res = yield* Effect.tryPromise({
      try: () =>
        defaultApiHttpBoundary.fetch("/api/v1/invoke", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          body: JSON.stringify(bodyObj)
        }),
      catch: (err) =>
        new RsiCardActionError({
          action,
          status: 0,
          code: "transport_error",
          message: err instanceof Error ? err.message : String(err)
        })
    })
    const text = yield* Effect.tryPromise({
      try: () => res.text(),
      catch: () =>
        new RsiCardActionError({
          action,
          status: res.status,
          code: "body_read_error",
          message: "Failed reading /api/v1/invoke response."
        })
    })
    return { status: res.status, text }
  })

export const invokeRsiActionRaw = Effect.fn("RsiCardActionClient.invokeRaw")(function* (
  action: string,
  input: Readonly<Record<string, unknown>>,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.fn.Return<
  { readonly result: Readonly<Record<string, unknown>>; readonly latencyMs: number },
  RsiCardActionError
> {
  const startedAtMs = yield* Clock.currentTimeMillis
  const payload: Record<string, unknown> = {
    action,
    ...(opts?.scope !== undefined ? { scope: opts.scope } : {}),
    ...(opts?.scopeId !== undefined && opts.scopeId.trim().length > 0
      ? { scope_id: opts.scopeId.trim() }
      : {}),
    input,
    options: { version: 1 }
  }

  const { status, text } = yield* executeInvokeHttp(action, payload)
  const endedAtMs = yield* Clock.currentTimeMillis
  const latencyMs = Math.max(0, endedAtMs - startedAtMs)

  const decoded = decodeInvokeJsonOption(text.trim())
  if (status < 200 || status >= 300) {
    const errRec =
      Option.isSome(decoded) && isPlainRecord(decoded.value.error) ? decoded.value.error : {}
    const code = strProp(errRec, "code") ?? `http_${status}`
    const message = strProp(errRec, "message") ?? `${action} failed (HTTP ${status})`
    return yield* new RsiCardActionError({ action, status, code, message })
  }

  const rawResult =
    Option.isSome(decoded) && isPlainRecord(decoded.value.result)
      ? decoded.value.result
      : {}
  return { result: rawResult, latencyMs }
})

const finalizeActionResult = (params: {
  readonly loopId: string
  readonly action: string
  readonly rawResult: Readonly<Record<string, unknown>>
  readonly latencyMs: number
  readonly fallbackStatus: RsiLoopStatus
  readonly baseSnapshot?: RsiChatInfoLoopSnapshot | null | undefined
  readonly explicitCapMicros?: number | undefined
}): RsiCardActionResult => {
  const extracted = extractRsiSnapshotFromInvokeResult(
    params.rawResult,
    params.action,
    params.baseSnapshot
  )
  const loopRec = isPlainRecord(params.rawResult["loop"]) ? params.rawResult["loop"] : {}
  const budgetRec = isPlainRecord(loopRec["budget"]) ? loopRec["budget"] : {}
  const resolvedLoopId =
    extracted?.loopId ?? strProp(params.rawResult, "loopId", "loop_id") ?? strProp(loopRec, "loopId") ?? params.loopId
  const status = (extracted?.status ?? params.fallbackStatus) as RsiLoopStatus
  const monthlyCapUsdMicros = Math.max(
    100_000,
    Math.trunc(
      params.explicitCapMicros ??
        extracted?.monthlyCapUsdMicros ??
        numProp(params.rawResult, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ??
        numProp(budgetRec, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ??
        40_000_000
    )
  )
  const spentUsdMicros = Math.max(
    0,
    Math.trunc(
      extracted?.spentUsdMicros ??
        numProp(params.rawResult, "tag_period_spend_micros", "spentUsdMicros") ??
        params.baseSnapshot?.spentUsdMicros ??
        0
    )
  )
  const snapshot: RsiChatInfoLoopSnapshot | null =
    extracted !== null
      ? {
          ...extracted,
          status,
          monthlyCapUsdMicros,
          spentUsdMicros
        }
      : params.baseSnapshot !== null && params.baseSnapshot !== undefined
        ? {
            ...params.baseSnapshot,
            status,
            monthlyCapUsdMicros,
            spentUsdMicros
          }
        : null

  patchRsiClientLoopOverride(resolvedLoopId, {
    status,
    monthlyCapUsdMicros,
    spentUsdMicros,
    ...(snapshot !== null ? { snapshot } : {}),
    busyAction: null,
    selectingCapMicros: null,
    lastRpcLatencyMs: params.latencyMs
  })

  return {
    loopId: resolvedLoopId,
    action: params.action,
    status,
    monthlyCapUsdMicros,
    spentUsdMicros,
    snapshot,
    latencyMs: params.latencyMs,
    rawResult: params.rawResult
  }
}

export const selectPresetCap = (
  loopId: string,
  monthlyCapUsdMicros: number,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    const cleanCap = Math.max(100_000, Math.trunc(monthlyCapUsdMicros))
    patchRsiClientLoopOverride(loopId, {
      monthlyCapUsdMicros: cleanCap,
      busyAction: "select_cap",
      selectingCapMicros: cleanCap
    })
    const { result, latencyMs } = yield* invokeRsiActionRaw(
      "openagents.rsi.guard.configure_cutoff",
      {
        loop_id: loopId,
        monthly_cap_usd_micros: cleanCap,
        auto_resume: false
      },
      opts
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          patchRsiClientLoopOverride(loopId, { busyAction: null, selectingCapMicros: null })
        })
      )
    )
    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.guard.configure_cutoff",
      rawResult: result,
      latencyMs,
      fallbackStatus: opts?.baseSnapshot?.status ?? "ready",
      baseSnapshot: opts?.baseSnapshot,
      explicitCapMicros: cleanCap
    })
  })

export const startLoop = (
  loopId: string,
  monthlyCapUsdMicros?: number | undefined,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    const startedAtMs = yield* Clock.currentTimeMillis
    const cleanCap =
      monthlyCapUsdMicros !== undefined ? Math.max(100_000, Math.trunc(monthlyCapUsdMicros)) : undefined
    patchRsiClientLoopOverride(loopId, {
      ...(cleanCap !== undefined ? { monthlyCapUsdMicros: cleanCap } : {}),
      busyAction: "start"
    })

    if (cleanCap !== undefined) {
      yield* invokeRsiActionRaw(
        "openagents.rsi.guard.configure_cutoff",
        {
          loop_id: loopId,
          monthly_cap_usd_micros: cleanCap,
          auto_resume: false
        },
        opts
      ).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            patchRsiClientLoopOverride(loopId, { busyAction: null })
          })
        )
      )
    }

    const startRes = yield* invokeRsiActionRaw(
      "openagents.rsi.start",
      {
        loop_id: loopId,
        ...(opts?.conversationId !== undefined && opts.conversationId.trim().length > 0
          ? { conversation_id: opts.conversationId.trim() }
          : {})
      },
      opts
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          patchRsiClientLoopOverride(loopId, { busyAction: null })
        })
      )
    )

    const statusOpt = yield* invokeRsiActionRaw(
      "openagents.rsi.status",
      { loop_id: loopId },
      opts
    ).pipe(Effect.option)

    const finishedAtMs = yield* Clock.currentTimeMillis
    const mergedRaw = Option.isSome(statusOpt)
      ? { ...startRes.result, ...statusOpt.value.result }
      : startRes.result

    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.start",
      rawResult: mergedRaw,
      latencyMs: Math.max(0, finishedAtMs - startedAtMs),
      fallbackStatus: "active",
      baseSnapshot: opts?.baseSnapshot,
      explicitCapMicros: cleanCap
    })
  })

export const pauseLoop = (
  loopId: string,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    patchRsiClientLoopOverride(loopId, { busyAction: "pause" })
    const { result, latencyMs } = yield* invokeRsiActionRaw(
      "openagents.rsi.pause",
      { loop_id: loopId },
      opts
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          patchRsiClientLoopOverride(loopId, { busyAction: null })
        })
      )
    )
    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.pause",
      rawResult: result,
      latencyMs,
      fallbackStatus: "paused_user",
      baseSnapshot: opts?.baseSnapshot
    })
  })

export const resumeLoop = (
  loopId: string,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    patchRsiClientLoopOverride(loopId, { busyAction: "resume" })
    const { result, latencyMs } = yield* invokeRsiActionRaw(
      "openagents.rsi.resume",
      {
        loop_id: loopId,
        ...(opts?.conversationId !== undefined && opts.conversationId.trim().length > 0
          ? { conversation_id: opts.conversationId.trim() }
          : {})
      },
      opts
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          patchRsiClientLoopOverride(loopId, { busyAction: null })
        })
      )
    )
    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.resume",
      rawResult: result,
      latencyMs,
      fallbackStatus: "active",
      baseSnapshot: opts?.baseSnapshot
    })
  })

export const raiseCap = (
  loopId: string,
  nextMonthlyCapUsdMicros: number,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    const cleanCap = Math.max(100_000, Math.trunc(nextMonthlyCapUsdMicros))
    patchRsiClientLoopOverride(loopId, {
      monthlyCapUsdMicros: cleanCap,
      busyAction: "raise_cap"
    })
    const { result, latencyMs } = yield* invokeRsiActionRaw(
      "openagents.rsi.guard.configure_cutoff",
      {
        loop_id: loopId,
        monthly_cap_usd_micros: cleanCap,
        auto_resume: true
      },
      opts
    ).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          patchRsiClientLoopOverride(loopId, { busyAction: null })
        })
      )
    )
    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.guard.configure_cutoff",
      rawResult: result,
      latencyMs,
      fallbackStatus: "active",
      baseSnapshot: opts?.baseSnapshot,
      explicitCapMicros: cleanCap
    })
  })

export const fetchLoopStatus = (
  loopId: string,
  opts?: RsiCardActionRequestOptions | undefined
): Effect.Effect<RsiCardActionResult, RsiCardActionError> =>
  Effect.gen(function* () {
    const { result, latencyMs } = yield* invokeRsiActionRaw(
      "openagents.rsi.status",
      { loop_id: loopId },
      opts
    )
    return finalizeActionResult({
      loopId,
      action: "openagents.rsi.status",
      rawResult: result,
      latencyMs,
      fallbackStatus: opts?.baseSnapshot?.status ?? "ready",
      baseSnapshot: opts?.baseSnapshot
    })
  })

export const RsiCardActionClient = {
  selectPresetCap,
  startLoop,
  pauseLoop,
  resumeLoop,
  raiseCap,
  fetchLoopStatus
} as const
