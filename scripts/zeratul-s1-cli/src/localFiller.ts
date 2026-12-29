/** Layer 3 — Constrained Local Argument / Prose Filler (`http://127.0.0.1:8093`, SSE streaming). */
import * as Effect from "effect/Effect"
import { isExecutableTool, type ExecutableToolName, type RoundDecision } from "./fsm.ts"
import { toOpenAiTools } from "./tools.ts"
import { assertLoopbackUrl } from "./zealotClient.ts"

export const DEFAULT_FILLER_URL = "http://127.0.0.1:8093" as const

export interface FillerHealth { readonly ok: boolean; readonly model: string; readonly backend: string; readonly error?: string | undefined }
export interface StreamedToolCall { readonly name: ExecutableToolName; readonly args: Record<string, unknown> }
export interface FillerResult {
  readonly ok: boolean; readonly content: string; readonly toolCall?: StreamedToolCall | undefined
  readonly ttftMs: number; readonly totalMs: number; readonly completionTokens: number; readonly tokPerSec: number
  readonly error?: string | undefined
}

const SYS_ANSWER = "You are Zeratul (z1), a local-first OpenAgents coding agent. FINAL ANSWER MODE: no tools are available. NEVER emit <tool_call>, <function=...>, or JSON tool calls. Answer directly and concisely from Working Memory."
const SYS_TOOL = "You are Zeratul (z1), a local-first OpenAgents coding agent. If you need workspace facts or actions, call a tool immediately (never say 'I will look/check' without calling a tool). In bash, always prefer rg or git ls-files (never raw grep -r or unpruned find). If no tool is needed, answer directly and concisely."

export const probeFillerHealth = (baseUrl: string = DEFAULT_FILLER_URL, fetchImpl: typeof fetch = fetch): Effect.Effect<FillerHealth> =>
  Effect.promise(async () => {
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(baseUrl)}/health`, { signal: AbortSignal.timeout(1200) })
      if (!res.ok) return { ok: false, model: "", backend: "", error: `HTTP ${res.status}` }
      const j = (await res.json()) as { status?: string; model?: string; backend?: string }
      return { ok: j.status === "ok", model: j.model ?? "qwen4-35b-a3b", backend: j.backend ?? "psionic-metal" }
    } catch (e) {
      return { ok: false, model: "", backend: "", error: e instanceof Error ? e.message : String(e) }
    }
  })

export const streamFillerCompletion = (input: {
  readonly baseUrl: string; readonly model: string; readonly decision: RoundDecision; readonly microContext: string
  readonly onFirstContentToken?: ((ttftMs: number) => void) | undefined
  readonly onDelta?: ((chunk: string) => void) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<FillerResult> =>
  Effect.promise(async () => {
    const fetchImpl = input.fetchImpl ?? fetch
    const t0 = performance.now()
    const isAnswer = input.decision.zone === "zone1_answer"
    const body = {
      model: input.model,
      stream: true,
      temperature: isAnswer ? 0.2 : 0.0,
      max_tokens: 768,
      tools: isAnswer ? [] : toOpenAiTools(input.decision.tools),
      tool_choice: input.decision.toolChoice,
      ...(isAnswer ? { stop: ["<tool_call>", "<function="] } : { parallel_tool_calls: false }),
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: "system", content: isAnswer ? SYS_ANSWER : SYS_TOOL },
        { role: "user", content: input.microContext }
      ]
    }
    try {
      const res = await fetchImpl(`${assertLoopbackUrl(input.baseUrl)}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45_000)
      })
      if (!res.ok || !res.body) {
        return { ok: false, content: "", ttftMs: 0, totalMs: performance.now() - t0, completionTokens: 0, tokPerSec: 0, error: `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 140)}` }
      }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = "", content = ""
      const tcMap = new Map<number, { name: string; args: string }>()
      let ttftMs = 0, emittedFirst = false, completionTokens = 0, metricTtft = 0, metricTps = 0

      const handleLine = (line: string): void => {
        if (!line.startsWith("data:")) return
        const payload = line.slice(5).trim()
        if (!payload || payload === "[DONE]") return
        let c: { choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }> } }>; usage?: { completion_tokens?: number }; psionic_metrics?: { ttftMs?: number; decodeTokPerSec?: number } }
        try { c = JSON.parse(payload) } catch { return }
        if (c.usage?.completion_tokens) completionTokens = c.usage.completion_tokens
        if (c.psionic_metrics?.ttftMs) metricTtft = c.psionic_metrics.ttftMs
        if (c.psionic_metrics?.decodeTokPerSec) metricTps = c.psionic_metrics.decodeTokPerSec
        const d = c.choices?.[0]?.delta
        if (typeof d?.content === "string" && d.content.length > 0) {
          if (ttftMs === 0) ttftMs = performance.now() - t0
          if (!emittedFirst) { emittedFirst = true; input.onFirstContentToken?.(ttftMs) }
          content += d.content
          input.onDelta?.(d.content)
        }
        for (const item of d?.tool_calls ?? []) {
          const fn = item.function
          if (!fn) continue
          if (ttftMs === 0) ttftMs = performance.now() - t0
          const idx = item.index ?? 0
          const cur = tcMap.get(idx) ?? { name: "", args: "" }
          if (fn.name) cur.name += fn.name
          if (fn.arguments) cur.args += fn.arguments
          tcMap.set(idx, cur)
        }
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          handleLine(buf.slice(0, nl).trim())
          buf = buf.slice(nl + 1)
        }
      }
      if (buf.trim()) handleLine(buf.trim())

      const totalMs = performance.now() - t0
      const finalTtft = metricTtft > 0 ? metricTtft : ttftMs
      const firstTc = [...tcMap.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]).find((t) => isExecutableTool(t.name))
      const estTokens = completionTokens > 0 ? completionTokens : Math.max(1, Math.ceil((content.length + (firstTc?.args.length ?? 0)) / 4))
      const tokPerSec = metricTps > 0 ? metricTps : estTokens / Math.max(0.001, (totalMs - finalTtft) / 1000)
      let toolCall: StreamedToolCall | undefined
      if (firstTc && isExecutableTool(firstTc.name)) {
        try { const p = firstTc.args.trim() ? JSON.parse(firstTc.args) : {}; toolCall = { name: firstTc.name, args: p && typeof p === "object" ? p : {} } }
        catch { toolCall = { name: firstTc.name, args: {} } }
      }
      return { ok: true, content: content.trim(), toolCall, ttftMs: finalTtft, totalMs, completionTokens: estTokens, tokPerSec }
    } catch (e) {
      return { ok: false, content: "", ttftMs: 0, totalMs: performance.now() - t0, completionTokens: 0, tokPerSec: 0, error: e instanceof Error ? e.message : String(e) }
    }
  })
