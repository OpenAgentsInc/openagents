/** Layer 1 — Standalone System One Zealot Client (`http://127.0.0.1:8094`) via Effect 4.2.0. */
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { ActionScore, ExecutableToolName, LegalActionName } from "./fsm.ts"

export const DEFAULT_ZEALOT_URL = "http://127.0.0.1:8094" as const

export class ZealotError extends Data.TaggedError("ZealotError")<{ readonly message: string }> {}

const HealthSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean), status: Schema.optionalKey(Schema.String), backend: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String), cartridge_count: Schema.optionalKey(Schema.Number), cartridges: Schema.optionalKey(Schema.Array(Schema.String))
})

const CartridgeResponseSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean), cartridge: Schema.optionalKey(Schema.String), latency_ms: Schema.optionalKey(Schema.Number),
  label: Schema.optionalKey(Schema.String), confidence: Schema.optionalKey(Schema.Number),
  scores: Schema.optionalKey(Schema.Array(Schema.Struct({ index: Schema.Number, score: Schema.Number, logit: Schema.Number }))),
  ranked_indices: Schema.optionalKey(Schema.Array(Schema.Number))
})

export interface ZealotHealth {
  readonly ok: boolean; readonly model: string; readonly backend: string
  readonly cartridgeCount: number; readonly cartridges: ReadonlyArray<string>; readonly error?: string | undefined
}
export interface S1SelectResult {
  readonly ok: boolean; readonly cartridge: string; readonly ranked: ReadonlyArray<{ readonly file: string; readonly score: number }>
  readonly latencyMs: number; readonly error?: string | undefined
}
export interface S1ActionResult {
  readonly ok: boolean; readonly cartridge: string; readonly scores: ReadonlyArray<ActionScore>
  readonly latencyMs: number; readonly error?: string | undefined
}
export interface S1VerifyResult {
  readonly ok: boolean; readonly cartridge: string; readonly label: "VERIFIED" | "UNVERIFIED" | "FAILED" | "OFFLINE"
  readonly confidence: number; readonly allowStop: boolean; readonly directive?: string | undefined
  readonly latencyMs: number; readonly error?: string | undefined
}

export function assertLoopbackUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, "")
  const u = new URL(clean)
  if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost" && u.hostname !== "::1") {
    throw new Error(`Refusing non-loopback endpoint: ${clean}`)
  }
  return clean
}

export const probeZealotHealth = (baseUrl: string = DEFAULT_ZEALOT_URL, fetchImpl: typeof fetch = fetch): Effect.Effect<ZealotHealth> =>
  Effect.promise(async () => {
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/health`, { signal: AbortSignal.timeout(1200) })
      if (!res.ok) return { ok: false, model: "", backend: "", cartridgeCount: 0, cartridges: [], error: `HTTP ${res.status}` }
      const d = Schema.decodeUnknownSync(HealthSchema)(await res.json())
      const cartridges = d.cartridges ?? []
      return { ok: d.ok === true || d.status === "ok", model: d.model ?? "zealot", backend: d.backend ?? "local", cartridgeCount: d.cartridge_count ?? cartridges.length, cartridges }
    } catch (e) {
      return { ok: false, model: "", backend: "", cartridgeCount: 0, cartridges: [], error: e instanceof Error ? e.message : String(e) }
    }
  })

const postCartridge = (baseUrl: string, body: Record<string, unknown>, timeoutMs: number, fetchImpl: typeof fetch) =>
  Effect.tryPromise({
    try: async () => {
      const t0 = performance.now()
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/v1/zealot/cartridge`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
      })
      const wallMs = performance.now() - t0
      if (!res.ok) throw new ZealotError({ message: `HTTP ${res.status}` })
      return { data: Schema.decodeUnknownSync(CartridgeResponseSchema)(await res.json()), wallMs }
    },
    catch: (e) => (e instanceof ZealotError ? e : new ZealotError({ message: e instanceof Error ? e.message : String(e) }))
  })

export const selectFilesWithS1 = (baseUrl: string, query: string, files: ReadonlyArray<string>, fetchImpl: typeof fetch = fetch): Effect.Effect<S1SelectResult> => {
  const capped = files.slice(0, 16)
  if (capped.length === 0) return Effect.succeed({ ok: true, cartridge: "oa.zealot.evidence.v3.7", ranked: [], latencyMs: 0 })
  const qLow = query.toLowerCase(), stop = new Set(["the", "and", "for", "with", "this", "that", "from", "how", "does", "work", "works", "find", "tell", "read", "code", "repo", "summarize", "subsystems", "workspace", "version", "name"])
  const qToks = [...new Set(qLow.split(/[^a-z0-9_.-]+/).filter((t) => t.length >= 3 && !stop.has(t)))]
  const lexScore = (f: string): number => {
    const low = f.toLowerCase(), base = low.slice(low.lastIndexOf("/") + 1)
    if ((low.length >= 4 && qLow.includes(low)) || (base.length >= 5 && base.includes(".") && qLow.includes(base))) return 1
    if (base === "license" || base === "readme.md") return 0.1
    let h = 0; for (const t of qToks) if (base.includes(t)) h += 2.5; else if (low.includes(t)) h += 1.8
    return qToks.length > 0 ? Math.min(1, h / (qToks.length * 1.5) + 0.05) : 0.25
  }
  return postCartridge(baseUrl, { cartridge: "oa.zealot.evidence.v3.7", query: query.slice(0, 512), candidates: capped }, 2500, fetchImpl).pipe(
    Effect.match({
      onFailure: (err) => ({ ok: false, cartridge: "oa.zealot.evidence.v3.7", ranked: capped.map((file) => ({ file, score: Number(lexScore(file).toFixed(4)) })).sort((a, b) => b.score - a.score), latencyMs: 0, error: err.message }),
      onSuccess: ({ data, wallMs }) => {
        const byIdx = new Map((data.scores ?? []).map((s) => [s.index, s.score]))
        const ranked = capped.map((file, i) => { const lex = lexScore(file), neural = byIdx.get(i) ?? lex; return { file, score: Number((lex >= 0.99 ? Math.max(neural, 0.95) : 0.7 * neural + 0.3 * lex).toFixed(4)) } }).sort((a, b) => b.score - a.score)
        return { ok: true, cartridge: data.cartridge ?? "oa.zealot.evidence.v3.7", ranked, latencyMs: data.latency_ms ?? wallMs }
      }
    })
  )
}
export const scoreActionWithS1 = (baseUrl: string, stateQuery: string, tools: ReadonlyArray<{ readonly name: ExecutableToolName; readonly description: string }>, fetchImpl: typeof fetch = fetch): Effect.Effect<S1ActionResult> => {
  const names: ReadonlyArray<LegalActionName> = ["ANSWER", ...tools.map((t) => t.name)]
  const candidates = ["ANSWER — Synthesize final grounded answer directly from existing evidence (no more tool calls)", ...tools.map((t) => `${t.name}: ${t.description}`.slice(0, 220))]
  return postCartridge(baseUrl, { cartridge: "oa.zealot.action.v1", query: stateQuery.slice(0, 768), candidates }, 1500, fetchImpl).pipe(
    Effect.match({
      onFailure: (err) => ({ ok: false, cartridge: "oa.zealot.action.v1", scores: [], latencyMs: 0, error: err.message }),
      onSuccess: ({ data, wallMs }) => {
        const byIdx = new Map((data.scores ?? []).map((s) => [s.index, s]))
        const order = data.ranked_indices?.length ? data.ranked_indices : (data.scores ?? []).map((s) => s.index)
        const scores: Array<ActionScore> = []
        for (const idx of order) { const action = names[idx], sc = byIdx.get(idx); if (action && sc) scores.push({ action, score: sc.score, logit: sc.logit }) }
        return { ok: true, cartridge: data.cartridge ?? "oa.zealot.action.v1", scores, latencyMs: data.latency_ms ?? wallMs }
      }
    })
  )
}

export const verifyAnswerWithS1 = (
  baseUrl: string, envelope: string, hasUnverifiedEdits: boolean, fetchImpl: typeof fetch = fetch
): Effect.Effect<S1VerifyResult> =>
  postCartridge(baseUrl, { cartridge: "oa.zealot.verify.v3.8", text: envelope.slice(0, 1800) }, 1500, fetchImpl).pipe(
    Effect.match({
      onFailure: (err) => ({ ok: false, cartridge: "oa.zealot.verify.v3.8", label: "OFFLINE" as const, confidence: 0, allowStop: true, latencyMs: 0, error: err.message }),
      onSuccess: ({ data, wallMs }) => {
        const raw = (data.label ?? "VERIFIED").toUpperCase()
        const label = raw === "FAILED" || raw === "UNVERIFIED" ? raw : ("VERIFIED" as const)
        const confidence = data.confidence ?? 0
        const reject = label === "FAILED" || (label === "UNVERIFIED" && hasUnverifiedEdits && confidence >= 0.8)
        return {
          ok: true, cartridge: data.cartridge ?? "oa.zealot.verify.v3.8", label, confidence, allowStop: !reject,
          directive: reject ? `S1 verify returned ${label} (p=${confidence.toFixed(2)}); run a real check before answering.` : undefined,
          latencyMs: data.latency_ms ?? wallMs
        }
      }
    })
  )
