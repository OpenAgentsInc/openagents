/**
 * Authenticated mobile-friendly daemon routes for real `ZCT1` v2 Zealot cartridges:
 * - `GET /api/zealot/cartridges` (alias `/zealot/cartridges`)
 * - `POST /api/zealot/cartridge` (alias `/zealot/cartridge`)
 *
 * Proxies directly to the local loopback `psionic-zealot-gate-serve` sidecar discovered
 * via `resolveCachedLocalDecisionEndpoint` (`OA_PSIONIC_DECISION_URL` / `PSIONIC_DECISION_URL` /
 * `http://127.0.0.1:${OA_PSIONIC_DECISION_PORT || 8094}`). Never fabricates synthetic scores.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  listZealotCartridges,
  requestZealotCartridge,
  resolveCachedLocalDecisionEndpoint,
  type ZealotCartridgeInfo,
  type ZealotCartridgeLineResult,
  type ZealotCartridgeResponse,
  type ZealotCartridgeScoreResult
} from "@openagentsinc/agent/providers/systemOneDecision.ts"

export type ZealotCartridgeAlias =
  | "route"
  | "flag-sec"
  | "meta-attn"
  | "verify"
  | "evidence"

export interface DaemonZealotCartridgesResponse {
  readonly available: boolean
  readonly endpoint: string | null
  readonly baseTrunkLoaded: boolean
  readonly baseTrunkPath?: string | undefined
  readonly cartridgeCount: number
  readonly cartridges: ReadonlyArray<ZealotCartridgeInfo>
}

export interface DaemonZealotCartridgeRequest {
  readonly cartridge: string
  readonly text?: string | undefined
  readonly query?: string | undefined
  readonly lines?: ReadonlyArray<string> | undefined
  readonly candidates?: ReadonlyArray<string> | undefined
  readonly superpose?: boolean | undefined
}

export interface DaemonZealotCartridgeResponse {
  readonly ok: boolean
  readonly cartridge: string
  readonly head_topo: string
  readonly trunk: string
  readonly tokens: number
  readonly latency_ms: number
  readonly superposed_count: number
  readonly label?: string | undefined
  readonly class_index?: number | undefined
  readonly confidence?: number | undefined
  readonly probabilities?: Readonly<Record<string, number>> | undefined
  readonly logits?: ReadonlyArray<number> | undefined
  readonly lines?: ReadonlyArray<ZealotCartridgeLineResult> | undefined
  readonly line_labels?: ReadonlyArray<ZealotCartridgeLineResult> | undefined
  readonly flagged_count?: number | undefined
  readonly scores?: ReadonlyArray<ZealotCartridgeScoreResult> | undefined
  readonly candidate_scores?: ReadonlyArray<ZealotCartridgeScoreResult> | undefined
  readonly ranked_indices?: ReadonlyArray<number> | undefined
}

export interface HandleDaemonZealotCartridgeRouteOptions {
  readonly explicitBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly listTimeoutMs?: number | undefined
  readonly callTimeoutMs?: number | undefined
}

const ALLOWED_CARTRIDGES: Readonly<Record<string, string>> = {
  route: "route",
  "flag-sec": "flag-sec",
  flag_sec: "flag-sec",
  "meta-attn": "meta-attn",
  meta_attn: "meta-attn",
  verify: "verify",
  evidence: "evidence",
  "exec-route": "exec-route",
  exec_route: "exec-route",
  "flag-bug": "flag-bug",
  flag_bug: "flag-bug",
  "flag-lint": "flag-lint",
  flag_lint: "flag-lint",
  select: "select",
  span: "span",
  "oa.zealot.route.v2": "oa.zealot.route.v2",
  "oa.zealot.flag-sec.v2": "oa.zealot.flag-sec.v2",
  "oa.zealot.meta-attn.v2": "oa.zealot.meta-attn.v2",
  "oa.zealot.verify.v2": "oa.zealot.verify.v2",
  "oa.zealot.evidence.v2": "oa.zealot.evidence.v2",
  "oa.zealot.route.v3": "oa.zealot.route.v3",
  "oa.zealot.flag-sec.v3": "oa.zealot.flag-sec.v3",
  "oa.zealot.meta-attn.v3": "oa.zealot.meta-attn.v3",
  "oa.zealot.verify.v3": "oa.zealot.verify.v3",
  "oa.zealot.evidence.v3": "oa.zealot.evidence.v3",
  "oa.zealot.exec-route.v3": "oa.zealot.exec-route.v3",
  "oa.zealot.flag-bug.v3": "oa.zealot.flag-bug.v3",
  "oa.zealot.flag-lint.v3": "oa.zealot.flag-lint.v3",
  "oa.zealot.select.v3": "oa.zealot.select.v3",
  "oa.zealot.span.v3": "oa.zealot.span.v3",
  "oa.zealot.evidence.v3.1": "oa.zealot.evidence.v3.1",
  "oa.zealot.route.v3.2": "oa.zealot.route.v3.2",
  "oa.zealot.verify.v3.2": "oa.zealot.verify.v3.2",
  "oa.zealot.flag-sec.v3.3": "oa.zealot.flag-sec.v3.3",
  "oa.zealot.flag-bug.v3.3": "oa.zealot.flag-bug.v3.3",
  "oa.zealot.flag-sec.v3.4": "oa.zealot.flag-sec.v3.4",
  "oa.zealot.verify.v3.4": "oa.zealot.verify.v3.4",
  "oa.zealot.route.v3.4c": "oa.zealot.route.v3.4c"
}

const MAX_TEXT_CHARS = 65_536
const MAX_QUERY_CHARS = 4_096
const MAX_SLOTS = 128

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  })
}

function invalidRequestResponse(message: string): Response {
  return jsonResponse({ _tag: "InvalidRequestError", ok: false, error: message, message }, 400)
}

function formatCartridgeProxyResponse(res: ZealotCartridgeResponse): DaemonZealotCartridgeResponse {
  return {
    ok: res.ok,
    cartridge: res.cartridge,
    head_topo: res.head_topo,
    trunk: res.trunk,
    tokens: res.tokens,
    latency_ms: res.latency_ms,
    superposed_count: res.superposed_count,
    ...(res.label !== undefined ? { label: res.label } : {}),
    ...(res.class_index !== undefined ? { class_index: res.class_index } : {}),
    ...(res.confidence !== undefined ? { confidence: res.confidence } : {}),
    ...(res.probabilities !== undefined ? { probabilities: res.probabilities } : {}),
    ...(res.logits !== undefined ? { logits: res.logits } : {}),
    ...(res.lines !== undefined ? { lines: res.lines, line_labels: res.lines } : {}),
    ...(res.flagged_count !== undefined ? { flagged_count: res.flagged_count } : {}),
    ...(res.scores !== undefined ? { scores: res.scores, candidate_scores: res.scores } : {}),
    ...(res.ranked_indices !== undefined ? { ranked_indices: res.ranked_indices } : {})
  }
}

function isStringArray(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

export const handleDaemonZealotCartridgeRequestEffect = (
  request: Request,
  options: HandleDaemonZealotCartridgeRouteOptions = {}
): Effect.Effect<Response | null> =>
  Effect.gen(function* () {
    const url = new URL(request.url, "http://127.0.0.1")
    const pathname = url.pathname

    if (
      (pathname === "/api/zealot/cartridges" || pathname === "/zealot/cartridges") &&
      request.method === "GET"
    ) {
      const endpoint = yield* resolveCachedLocalDecisionEndpoint({
        explicitBaseUrl: options.explicitBaseUrl,
        env: options.env,
        fetchImpl: options.fetchImpl,
        probeTimeoutMs: 250
      })

      if (!endpoint) {
        const offline: DaemonZealotCartridgesResponse = {
          available: false,
          endpoint: null,
          baseTrunkLoaded: false,
          cartridgeCount: 0,
          cartridges: []
        }
        return jsonResponse(offline, 200)
      }

      const listedOpt = yield* listZealotCartridges(endpoint, {
        timeoutMs: options.listTimeoutMs ?? 2_000,
        fetchImpl: options.fetchImpl
      }).pipe(Effect.option)

      if (Option.isNone(listedOpt) || !listedOpt.value.ok) {
        const unavailable: DaemonZealotCartridgesResponse = {
          available: false,
          endpoint: endpoint.baseUrl,
          baseTrunkLoaded: false,
          cartridgeCount: 0,
          cartridges: []
        }
        return jsonResponse(unavailable, 200)
      }

      const listed = listedOpt.value
      const payload: DaemonZealotCartridgesResponse = {
        available: true,
        endpoint: endpoint.baseUrl,
        baseTrunkLoaded: listed.base_trunk_loaded,
        ...(listed.base_trunk_path !== undefined ? { baseTrunkPath: listed.base_trunk_path } : {}),
        cartridgeCount: listed.cartridge_count,
        cartridges: listed.cartridges
      }
      return jsonResponse(payload, 200)
    }

    if (
      (pathname === "/api/zealot/cartridge" || pathname === "/zealot/cartridge") &&
      request.method === "POST"
    ) {
      const rawTextOpt = yield* Effect.tryPromise(() => request.text()).pipe(Effect.option)
      if (Option.isNone(rawTextOpt)) {
        return invalidRequestResponse("Unable to read request body for /api/zealot/cartridge")
      }
      let parsed: unknown
      try {
        const raw = rawTextOpt.value
        parsed = raw.trim().length > 0 ? JSON.parse(raw) : {}
      } catch {
        return invalidRequestResponse("Malformed JSON body for /api/zealot/cartridge")
      }

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return invalidRequestResponse("Request body must be a JSON object")
      }

      const body = parsed as Record<string, unknown>
      const rawCartridge = typeof body["cartridge"] === "string" ? body["cartridge"].trim() : ""
      const normalizedCartridge = ALLOWED_CARTRIDGES[rawCartridge]
      if (!normalizedCartridge) {
        return invalidRequestResponse(
          "Field 'cartridge' must be one of: route, flag-sec, meta-attn, verify, evidence, exec-route, flag-bug, select, span (or full oa.zealot.<name>.v2/v3.x ID)"
        )
      }

      if (body["text"] !== undefined && typeof body["text"] !== "string") {
        return invalidRequestResponse("Field 'text' must be a string")
      }
      if (body["query"] !== undefined && typeof body["query"] !== "string") {
        return invalidRequestResponse("Field 'query' must be a string")
      }
      if (body["lines"] !== undefined && !isStringArray(body["lines"])) {
        return invalidRequestResponse("Field 'lines' must be an array of strings")
      }
      if (body["candidates"] !== undefined && !isStringArray(body["candidates"])) {
        return invalidRequestResponse("Field 'candidates' must be an array of strings")
      }
      if (body["superpose"] !== undefined && typeof body["superpose"] !== "boolean") {
        return invalidRequestResponse("Field 'superpose' must be a boolean")
      }

      const text =
        typeof body["text"] === "string" ? body["text"].slice(0, MAX_TEXT_CHARS) : undefined
      const query =
        typeof body["query"] === "string" ? body["query"].slice(0, MAX_QUERY_CHARS) : undefined
      const lines = isStringArray(body["lines"]) ? body["lines"].slice(0, MAX_SLOTS) : undefined
      const candidates = isStringArray(body["candidates"])
        ? body["candidates"].slice(0, MAX_SLOTS)
        : undefined
      const superpose = body["superpose"] === true ? true : undefined

      const endpoint = yield* resolveCachedLocalDecisionEndpoint({
        explicitBaseUrl: options.explicitBaseUrl,
        env: options.env,
        fetchImpl: options.fetchImpl,
        probeTimeoutMs: 250
      })

      if (!endpoint) {
        return jsonResponse(
          {
            ok: false,
            available: false,
            error: "Local psionic-zealot-gate-serve endpoint is unavailable"
          },
          503
        )
      }

      const outcome = yield* requestZealotCartridge(
        endpoint,
        {
          cartridge: normalizedCartridge,
          text,
          query,
          lines,
          candidates,
          superpose
        },
        {
          timeoutMs: options.callTimeoutMs ?? 10_000,
          fetchImpl: options.fetchImpl
        }
      ).pipe(
        Effect.match({
          onSuccess: (value) => ({ ok: true as const, value }),
          onFailure: (error) => ({ ok: false as const, error })
        })
      )

      if (!outcome.ok) {
        const upstreamStatus = outcome.error.status
        const status =
          upstreamStatus !== undefined && upstreamStatus >= 400 && upstreamStatus < 500
            ? upstreamStatus
            : 502
        return jsonResponse(
          {
            ok: false,
            error: outcome.error.message
          },
          status
        )
      }

      return jsonResponse(formatCartridgeProxyResponse(outcome.value), 200)
    }

    return null
  })
