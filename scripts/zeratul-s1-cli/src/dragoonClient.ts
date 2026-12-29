/** Layer 2 — Tier-2 Mechanical Hands (`http://127.0.0.1:8095`): Compact, Apply, Tassadar (`exec_vm`). */
import * as Effect from "effect/Effect"
import { assertLoopbackUrl } from "./zealotClient.ts"

export const DEFAULT_DRAGOON_URL = "http://127.0.0.1:8095" as const
export const DRAGOON_COMPACT_THRESHOLD_CHARS = 1500 as const

export interface DragoonHealth {
  readonly ok: boolean; readonly backend: string
  readonly compactLoaded: boolean; readonly applyLoaded: boolean; readonly tassadarLoaded: boolean
  readonly error?: string | undefined
}
export interface CompactOutcome {
  readonly ok: boolean; readonly text: string; readonly rawBytes: number; readonly compactedBytes: number
  readonly latencyMs: number; readonly usedDragoon: boolean; readonly reason?: string | undefined
}
export interface ApplyOutcome { readonly ok: boolean; readonly merged?: string | undefined; readonly latencyMs: number; readonly reason?: string | undefined }
export interface TassadarOutcome { readonly ok: boolean; readonly program: string; readonly output: string; readonly latencyMs: number; readonly reason?: string | undefined }

export const probeDragoonHealth = (baseUrl: string = DEFAULT_DRAGOON_URL, fetchImpl: typeof fetch = fetch): Effect.Effect<DragoonHealth> =>
  Effect.promise(async () => {
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/health`, { signal: AbortSignal.timeout(1200) })
      if (!res.ok) return { ok: false, backend: "", compactLoaded: false, applyLoaded: false, tassadarLoaded: false, error: `HTTP ${res.status}` }
      const j = (await res.json()) as { ok?: boolean; status?: string; backend?: string; models?: Record<string, { loaded?: boolean }> }
      return {
        ok: j.ok === true || j.status === "ok",
        backend: j.backend ?? "local",
        compactLoaded: j.models?.compact?.loaded === true,
        applyLoaded: j.models?.apply?.loaded === true,
        tassadarLoaded: j.models?.tassadar?.loaded === true
      }
    } catch (e) {
      return { ok: false, backend: "", compactLoaded: false, applyLoaded: false, tassadarLoaded: false, error: e instanceof Error ? e.message : String(e) }
    }
  })

export const compactWithDragoon = (baseUrl: string, goal: string, toolOutput: string, fetchImpl: typeof fetch = fetch): Effect.Effect<CompactOutcome> =>
  Effect.promise(async () => {
    const rawBytes = Buffer.byteLength(toolOutput, "utf8")
    const fallback = (reason: string, latencyMs: number): CompactOutcome => {
      const text = `${toolOutput.slice(0, 560)}\n…[omitted ${Math.max(0, toolOutput.length - 900)} chars]…\n${toolOutput.slice(-340)}`
      return { ok: false, text, rawBytes, compactedBytes: Buffer.byteLength(text, "utf8"), latencyMs, usedDragoon: false, reason }
    }
    const t0 = performance.now()
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/v1/dragoon/compact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal: goal.slice(0, 300), toolOutput: toolOutput.slice(0, 12000), maxTokens: 72, ffnWidth: 1408 }),
        signal: AbortSignal.timeout(4000)
      })
      const latencyMs = performance.now() - t0
      if (!res.ok) return fallback(`http_${res.status}`, latencyMs)
      const compacted = (((await res.json()) as { compacted?: string }).compacted ?? "").trim()
      if (!compacted) return fallback("empty", latencyMs)
      return { ok: true, text: compacted, rawBytes, compactedBytes: Buffer.byteLength(compacted, "utf8"), latencyMs, usedDragoon: true }
    } catch (e) {
      return fallback(e instanceof Error ? e.message : String(e), performance.now() - t0)
    }
  })

export const applyEditWithDragoon = (
  baseUrl: string,
  input: { readonly filePath: string; readonly originalFile: string; readonly editSketch: string; readonly goal: string },
  fetchImpl: typeof fetch = fetch
): Effect.Effect<ApplyOutcome> =>
  Effect.promise(async () => {
    const t0 = performance.now()
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/v1/dragoon/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file: input.filePath, language: input.filePath, goal: input.goal.slice(0, 240),
          originalFile: input.originalFile, editSketch: input.editSketch, maxTokens: 512, ffnWidth: 1408
        }),
        signal: AbortSignal.timeout(6000)
      })
      const latencyMs = performance.now() - t0
      if (!res.ok) return { ok: false, latencyMs, reason: `http_${res.status}` }
      const merged = ((await res.json()) as { merged?: string }).merged ?? ""
      return merged ? { ok: true, merged, latencyMs } : { ok: false, latencyMs, reason: "empty" }
    } catch (e) {
      return { ok: false, latencyMs: performance.now() - t0, reason: e instanceof Error ? e.message : String(e) }
    }
  })

/** Deterministic Ch. 226 stack-VM evaluator (`push`, `add`, `sub`, `mul`, `div`, `mod`, `store`, `load`, `dup`, `out`, `ret`). */
export function evalCh226Asm(asm: string): { readonly ok: boolean; readonly values: ReadonlyArray<bigint>; readonly error?: string } {
  const stack: Array<bigint> = []
  const mem = new Map<bigint, bigint>()
  const outputs: Array<bigint> = []
  let fuel = 4096
  for (const raw of asm.split(/[;\n]/).map((s) => s.trim()).filter(Boolean)) {
    if (--fuel <= 0) return { ok: false, values: outputs, error: "fuel_exhausted" }
    const [opRaw, arg] = raw.split(/\s+/, 2)
    const op = opRaw?.toLowerCase()
    if (op === "push") {
      if (!arg || !/^-?\d+$/.test(arg)) return { ok: false, values: outputs, error: `bad_push:${arg ?? ""}` }
      stack.push(BigInt(arg))
    } else if (op === "add" || op === "sub" || op === "mul" || op === "div" || op === "mod") {
      const b = stack.pop(); const a = stack.pop()
      if (a === undefined || b === undefined) return { ok: false, values: outputs, error: "stack_underflow" }
      if ((op === "div" || op === "mod") && b === 0n) return { ok: false, values: outputs, error: "div_zero" }
      stack.push(op === "add" ? a + b : op === "sub" ? a - b : op === "mul" ? a * b : op === "div" ? a / b : a % b)
    } else if (op === "store") {
      const v = stack.pop(); const addr = stack.pop()
      if (v === undefined || addr === undefined) return { ok: false, values: outputs, error: "stack_underflow" }
      mem.set(addr, v)
    } else if (op === "load") {
      const addr = stack.pop()
      if (addr === undefined) return { ok: false, values: outputs, error: "stack_underflow" }
      stack.push(mem.get(addr) ?? 0n)
    } else if (op === "dup") {
      if (stack.length === 0) return { ok: false, values: outputs, error: "stack_underflow" }
      stack.push(stack[stack.length - 1]!)
    } else if (op === "out") {
      const v = stack.pop()
      if (v === undefined) return { ok: false, values: outputs, error: "stack_underflow" }
      outputs.push(v)
    } else if (op === "ret" || op === "halt") {
      return { ok: true, values: outputs.length > 0 ? outputs : stack.slice(-1) }
    } else {
      return { ok: false, values: outputs, error: `unknown_op:${op ?? ""}` }
    }
  }
  return { ok: true, values: outputs.length > 0 ? outputs : stack.slice(-1) }
}

export const runTassadarExecVm = (
  baseUrl: string,
  input: { readonly task: string; readonly asm?: string | undefined; readonly domain?: string | undefined },
  fetchImpl: typeof fetch = fetch
): Effect.Effect<TassadarOutcome> =>
  Effect.promise(async () => {
    const t0 = performance.now()
    if (input.asm) {
      const ev = evalCh226Asm(input.asm)
      return { ok: ev.ok, program: input.asm, output: ev.ok ? ev.values.map(String).join(", ") : `trap: ${ev.error}`, latencyMs: performance.now() - t0, reason: ev.error }
    }
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/v1/tassadar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: input.task, task: input.task, domain: input.domain, maxTokens: 256, ffnWidth: 1408 }),
        signal: AbortSignal.timeout(5000)
      })
      const latencyMs = performance.now() - t0
      if (!res.ok) return { ok: false, program: "", output: "", latencyMs, reason: `http_${res.status}` }
      const j = (await res.json()) as { asm?: string; program?: string; raw?: string; output?: string }
      const program = (j.asm ?? j.program ?? j.raw ?? "").trim()
      const ev = program ? evalCh226Asm(program) : { ok: false, values: [], error: "empty_program" }
      return {
        ok: ev.ok || Boolean(j.output),
        program,
        output: ev.ok && ev.values.length > 0 ? ev.values.map(String).join(", ") : (j.output ?? program.slice(0, 200)),
        latencyMs,
        reason: ev.ok ? undefined : ev.error
      }
    } catch (e) {
      return { ok: false, program: "", output: "", latencyMs: performance.now() - t0, reason: e instanceof Error ? e.message : String(e) }
    }
  })
