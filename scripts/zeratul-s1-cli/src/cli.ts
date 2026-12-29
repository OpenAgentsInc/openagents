/** Standalone Zeratul System-One-Only Coding Agent CLI (`z1`). */
import * as path from "node:path"
import * as readline from "node:readline/promises"
import * as Effect from "effect/Effect"
import { DEFAULT_DRAGOON_URL, DRAGOON_COMPACT_THRESHOLD_CHARS, compactWithDragoon, probeDragoonHealth } from "./dragoonClient.ts"
import { decideRoundControl, isReadOnlyTool, toolCallSignature, type ExecutableToolName } from "./fsm.ts"
import { DEFAULT_FILLER_URL, probeFillerHealth, streamFillerCompletion, type FillerHealth } from "./localFiller.ts"
import { StreamRenderer, type WritableOut } from "./streamRenderer.ts"
import { TOOL_SPECS, discoverRepoFiles, executeTool, prefetchFileSlot } from "./tools.ts"
import {
  compileMicroContext, createWorkingMemory, formatVerifyEnvelope, pushEvidence,
  setSelectedFiles, summarizeForActionGate, upsertFileSlot, type TurnMemo, type WorkingMemory
} from "./workingMemory.ts"
import { DEFAULT_ZEALOT_URL, probeZealotHealth, scoreActionWithS1, selectFilesWithS1, verifyAnswerWithS1 } from "./zealotClient.ts"

export interface CliFlags {
  readonly prompt?: string | undefined; readonly cwd: string; readonly maxRounds: number
  readonly json: boolean; readonly trace: boolean; readonly s1Only: boolean; readonly help: boolean
}

export const HELP_TEXT = [
  "z1 — Standalone Zeratul System-One-Only Coding Agent CLI ($0.00 local)",
  "Usage: node scripts/zeratul-s1-cli/bin/z1.mjs [--cwd <dir>] [--max-rounds <n>] [--json] [--trace] [--s1-only] [prompt]"
].join("\n")

export function parseFlags(argv: ReadonlyArray<string>, defaultCwd = process.cwd()): CliFlags {
  let cwd = defaultCwd, maxRounds = 8, json = false, trace = false, s1Only = false, help = false
  const rest: Array<string> = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === "--cwd" && argv[i + 1]) cwd = path.resolve(argv[++i]!)
    else if (a === "--max-rounds" && argv[i + 1]) maxRounds = Math.max(1, Math.min(20, Number.parseInt(argv[++i]!, 10) || 8))
    else if (a === "--json") json = true
    else if (a === "--trace") trace = true
    else if (a === "--s1-only") s1Only = true
    else if (a === "--help" || a === "-h") help = true
    else rest.push(a)
  }
  return { prompt: rest.join(" ").trim() || undefined, cwd, maxRounds, json, trace, s1Only, help }
}

const findExplicitFile = (goal: string, files: ReadonlyArray<string>): string | undefined => files.find((f) => goal.includes(f))
export const isDeferredIntentWithoutTool = (text: string): boolean =>
  text.length < 280 && /\b(I'll|I will|Let me)\s+(take a look|explore|check|read|inspect|look at|run|open|examine|fix)\b/i.test(text)
export const hasRawToolSpill = (text: string): boolean =>
  /<tool_call|<function=|\{\s*"name"\s*:\s*"(?:list|glob|grep|read|edit|write|bash|exec_vm)"\s*,\s*"arguments"\s*:/i.test(text)

export interface TurnSummary {
  readonly ok: boolean; readonly answer: string; readonly rounds: number; readonly fillerCalls: number
  readonly s1Ms: number; readonly s1PrefetchMs: number; readonly dragoonMs: number; readonly totalMs: number
  readonly wmTokens: number; readonly kvCacheHitPct: number; readonly duplicateAttempts: number; readonly prefetchedFiles: ReadonlyArray<string>
}

export const runAgentTurn = (input: {
  readonly prompt: string; readonly flags: CliFlags; readonly recentTurns?: ReadonlyArray<TurnMemo> | undefined
  readonly zealotUrl?: string | undefined; readonly dragoonUrl?: string | undefined; readonly fillerUrl?: string | undefined
  readonly stdout?: WritableOut | undefined; readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<TurnSummary> =>
  Effect.gen(function* () {
    const tStart = performance.now()
    const zealotUrl = input.zealotUrl ?? process.env.Z1_ZEALOT_URL ?? DEFAULT_ZEALOT_URL
    const dragoonUrl = input.dragoonUrl ?? process.env.Z1_DRAGOON_URL ?? DEFAULT_DRAGOON_URL
    const fillerUrl = input.fillerUrl ?? process.env.Z1_FILLER_URL ?? DEFAULT_FILLER_URL
    const fetchImpl = input.fetchImpl ?? fetch
    const renderer = new StreamRenderer({ json: input.flags.json, trace: input.flags.trace, stdout: input.stdout })

    const [zHealth, dHealth, fHealth] = yield* Effect.all([
      probeZealotHealth(zealotUrl, fetchImpl),
      probeDragoonHealth(dragoonUrl, fetchImpl),
      input.flags.s1Only ? Effect.succeed<FillerHealth>({ ok: true, model: "disabled", backend: "s1-only" }) : probeFillerHealth(fillerUrl, fetchImpl)
    ])

    renderer.banner({
      zealotText: zHealth.ok ? `:8094 Zealot (${zHealth.cartridgeCount} carts)` : ":8094 Zealot (offline)",
      dragoonText: dHealth.ok ? ":8095 Dragoon" : ":8095 Dragoon (offline)",
      fillerText: input.flags.s1Only ? ":8093 skipped" : fHealth.ok ? ":8093 PQ4A" : ":8093 offline",
      s1Only: input.flags.s1Only
    })
    if (!zHealth.ok) renderer.warning(`Zealot :8094 offline (${zHealth.error ?? "unreachable"}) — S1 scores unavailable`)
    if (!dHealth.ok) renderer.warning(`Dragoon :8095 offline (${dHealth.error ?? "unreachable"}) — deterministic fallback`)
    if (!input.flags.s1Only && !fHealth.ok) renderer.warning(`Filler :8093 offline (${fHealth.error ?? "unreachable"})`)

    let wm: WorkingMemory = createWorkingMemory(input.prompt, input.flags.cwd, input.recentTurns)
    const repoFiles = discoverRepoFiles(input.flags.cwd, 16, input.prompt)
    let s1TotalMs = 0, s1PrefetchMs = 0, dragoonTotalMs = 0, fillerCalls = 0, finalAnswer = "", lastTps = 0, nudgedIntent = false
    let r2PromptToks = 0, r2CachedToks = 0, duplicateAttempts = 0
    const prefetchedFiles: Array<string> = []

    const runAndRecordTool = (round: number, tool: ExecutableToolName, args: Record<string, unknown>) =>
      Effect.gen(function* () {
        const res = yield* executeTool({ tool, args, cwd: input.flags.cwd, goal: input.prompt, dragoonUrl, fetchImpl })
        let summaryText = tool === "read" && res.fileSlot ? `loaded ${res.fileSlot.path} (${res.fileSlot.range}) into FileSlots` : res.output, compacted = false
        let compactMeta: { rawBytes: number; compactedBytes: number; latencyMs: number; usedDragoon: boolean } | undefined
        const needCompact = (res.exitCode !== 0 && res.output.length > DRAGOON_COMPACT_THRESHOLD_CHARS) || (tool === "bash" && res.output.length > DRAGOON_COMPACT_THRESHOLD_CHARS)
        if ((tool === "bash" || tool === "grep") && needCompact) {
          const c = yield* compactWithDragoon(dragoonUrl, input.prompt, res.output, fetchImpl)
          dragoonTotalMs += c.latencyMs; compacted = true
          summaryText = c.usedDragoon && res.exitCode === 0 && c.text.length < 220 ? `${c.text}\n${res.output.slice(0, 260)}\n...\n${res.output.slice(-300)}` : c.text
          compactMeta = { rawBytes: c.rawBytes, compactedBytes: Buffer.byteLength(summaryText, "utf8"), latencyMs: c.latencyMs, usedDragoon: c.usedDragoon }
        }
        renderer.toolExec(round, tool, res.latencyMs, res.detail, res.ok, compactMeta)
        if (res.fileSlot) wm = upsertFileSlot(wm, res.fileSlot)
        wm = pushEvidence(wm, { tool, summary: summaryText, ok: res.ok, compacted, signature: toolCallSignature(tool, args) })
        const isVerifyCmd = res.command !== undefined && res.exitCode !== undefined && !/^(?:cd\s+\S+\s*&&\s*)?(?:cat|ls|head|tail|pwd)\b/.test(res.command.trim())
        wm = {
          ...wm,
          editEpoch: res.editedFile ? wm.editEpoch + 1 : wm.editEpoch,
          editedFiles: res.editedFile && !wm.editedFiles.includes(res.editedFile) ? [...wm.editedFiles, res.editedFile] : wm.editedFiles,
          recentCalls: res.editedFile ? [] : wm.recentCalls,
          consecReadOnly: isReadOnlyTool(tool) ? wm.consecReadOnly + 1 : 0,
          consecToolErrors: res.ok ? 0 : wm.consecToolErrors + 1,
          lastToolOk: res.ok,
          lastVerification: res.editedFile ? undefined : isVerifyCmd ? { command: res.command!, exitCode: res.exitCode!, output: summaryText } : wm.lastVerification,
          verifyDirective: undefined
        }
      })

    for (let round = 1; round <= input.flags.maxRounds; round += 1) {
      wm = { ...wm, round }
      if (round === 1 && repoFiles.length > 0 && zHealth.ok) {
        const pfT0 = performance.now()
        const sel = yield* selectFilesWithS1(zealotUrl, input.prompt, repoFiles, fetchImpl)
        if (sel.ok) {
          s1TotalMs += sel.latencyMs
          const top = sel.ranked.map((r) => r.file)
          wm = setSelectedFiles(wm, top); renderer.s1Select(round, sel.latencyMs, top)
          const explicit = findExplicitFile(input.prompt, repoFiles)
          const pfTargets = [...new Set([...(explicit ? [explicit] : []), ...sel.ranked.filter((r) => r.score >= 0.45).map((r) => r.file)])].slice(0, 3)
          for (const rel of pfTargets) {
            const slot = prefetchFileSlot(input.flags.cwd, rel, 120)
            if (slot) { wm = upsertFileSlot(wm, slot); wm = { ...wm, recentCalls: [...wm.recentCalls, toolCallSignature("read", { path: rel })].slice(-24) }; prefetchedFiles.push(rel); renderer.toolExec(round, "read", slot.latencyMs, `${rel} (${slot.range} prefetch)`, true) }
          }
          s1PrefetchMs = performance.now() - pfT0
        } else renderer.warning(`S1 select error: ${sel.error}`)
      }

      const act = zHealth.ok ? yield* scoreActionWithS1(zealotUrl, summarizeForActionGate(wm), TOOL_SPECS, fetchImpl) : { ok: false, cartridge: "oa.zealot.action.v1", scores: [], latencyMs: 0, error: "offline" }
      if (act.ok) s1TotalMs += act.latencyMs
      const decision = decideRoundControl({ wm, maxRounds: input.flags.maxRounds, scores: act.ok ? act.scores : undefined })
      const zLabel = decision.zone === "zone1_answer" ? "zone1 FORCE_ANSWER" : decision.zone === "zone2_lock" ? `zone2 LOCK ${decision.lockedTool}` : `zone3 ABSTAIN [${decision.tools.join(",")}]`
      const zDetail = decision.zone === "zone1_answer" ? `(p=${decision.answerProb.toFixed(2)}, ${decision.reason})` : `(p=${decision.topToolProb.toFixed(2)}, Δ=${decision.margin.toFixed(2)})`
      renderer.s1Action(round, act.latencyMs, zLabel, zDetail, decision.zone === "zone3_abstain", act.scores)

      if (input.flags.s1Only) {
        const target = findExplicitFile(input.prompt, repoFiles) ?? wm.selectedFiles[0]
        const mathHit = /\b\d+\s*[*+\-/]\s*\d+/.test(input.prompt)
        if (round === 1 && (decision.lockedTool === "exec_vm" || mathHit)) { yield* runAndRecordTool(round, "exec_vm", { task: input.prompt }); continue }
        if (round === 1 && target && !wm.fileSlots.some((s) => s.path === target)) { yield* runAndRecordTool(round, "read", { path: target, start_line: 1, end_line: 120 }); continue }
        if (round === 1 && !target) { yield* runAndRecordTool(round, "list", { path: "." }); continue }
        const { tokens } = compileMicroContext(wm)
        const slotPreview = wm.fileSlots[0] ? [`- slot ${wm.fileSlots[0].path} (${wm.fileSlots[0].range}): ${wm.fileSlots[0].excerpt.replace(/\s+/g, " ").slice(0, 200)}`] : []
        finalAnswer = [`[s1-only · 0 calls to :8093 · wm=${tokens} tok]`, ...slotPreview, ...wm.evidenceRing.map((e) => `- ${e.tool} (${e.ok ? "ok" : "err"}): ${e.summary.slice(0, 220)}`)].join("\n")
        renderer.streamStart(round, 0, tokens); renderer.delta(round, finalAnswer); renderer.endStream()
        const ver = zHealth.ok ? yield* verifyAnswerWithS1(zealotUrl, formatVerifyEnvelope(wm, finalAnswer), wm.editEpoch > 0 && !wm.lastVerification, fetchImpl) : { ok: false, cartridge: "oa.zealot.verify.v3.8", label: "OFFLINE" as const, confidence: 0, allowStop: true, latencyMs: 0 }
        s1TotalMs += ver.latencyMs
        renderer.s1Verify({ round, latencyMs: ver.latencyMs, label: ver.label, allowStop: ver.allowStop, totalSec: (performance.now() - tStart) / 1000, s1TotalMs, dragoonTotalMs })
        break
      }

      if (decision.zone === "zone2_lock" && decision.lockedTool === "read") {
        const target = findExplicitFile(input.prompt, repoFiles) ?? wm.selectedFiles[0]
        if (target && !wm.fileSlots.some((s) => s.path === target)) { yield* runAndRecordTool(round, "read", { path: target, start_line: 1, end_line: 120 }); continue }
      }
      if (decision.zone === "zone2_lock" && decision.lockedTool === "list" && !wm.recentCalls.includes(toolCallSignature("list", { path: "." }))) {
        yield* runAndRecordTool(round, "list", { path: "." }); continue
      }

      const { text: microContext, tokens: wmTokens, staticPrefix, volatileSuffix } = compileMicroContext(wm)
      fillerCalls += 1
      let started = false
      const fill = yield* streamFillerCompletion({
        baseUrl: fillerUrl, model: fHealth.model || "qwen4-35b-a3b", decision, microContext, staticPrefix, volatileSuffix,
        onFirstContentToken: (ttft) => { started = true; renderer.streamStart(round, ttft, wmTokens) },
        onDelta: (chunk) => renderer.delta(round, chunk),
        fetchImpl
      })
      if (started) renderer.endStream()
      lastTps = fill.tokPerSec
      if ((fill.promptTokens ?? 0) > 0) { r2PromptToks += fill.promptTokens!; r2CachedToks += fill.cachedTokens ?? 0 }
      if (!fill.ok) { renderer.warning(`Filler :8093 failed: ${fill.error}`); finalAnswer = `Local filler unavailable (${fill.error ?? "error"}).`; break }

      if (fill.toolCall && decision.zone !== "zone1_answer") {
        const sig = toolCallSignature(fill.toolCall.name, fill.toolCall.args)
        const dup = decideRoundControl({ wm, maxRounds: input.flags.maxRounds, scores: act.scores, proposedSignature: sig })
        if (dup.reason === "duplicate_call") {
          duplicateAttempts += 1; renderer.warning(`Duplicate tool call blocked (${fill.toolCall.name}) — nudging different action`)
          wm = pushEvidence(wm, { tool: fill.toolCall.name, summary: `Blocked duplicate ${fill.toolCall.name} with identical args; use a different start_line, tool (bash/grep/write/edit), or synthesize answer.`, ok: false, compacted: false })
          wm = { ...wm, consecToolErrors: wm.consecToolErrors + 1 }; continue
        }
        yield* runAndRecordTool(round, fill.toolCall.name, fill.toolCall.args)
        continue
      }

      if (!fill.content.trim() && round < input.flags.maxRounds) { renderer.warning("Empty filler output with no valid tool call — forcing answer next round"); wm = { ...wm, consecToolErrors: 2 }; continue }
      if (!nudgedIntent && round < input.flags.maxRounds && (hasRawToolSpill(fill.content) || (wm.evidenceRing.length === 0 && isDeferredIntentWithoutTool(fill.content)))) {
        nudgedIntent = true; renderer.warning("Unparsed tool spill or deferred intent — unlocking tools next round")
        wm = { ...wm, consecToolErrors: 0, verifyDirective: "Previous reply spilled raw tool JSON or promised an action without calling a tool. Emit a real tool call now to gather workspace facts, then answer." }; continue
      }

      finalAnswer = fill.content
      const hasFailedCheck = wm.lastVerification !== undefined && wm.lastVerification.exitCode !== 0
      const ver = zHealth.ok ? yield* verifyAnswerWithS1(zealotUrl, formatVerifyEnvelope(wm, finalAnswer), wm.editEpoch > 0 && !wm.lastVerification, fetchImpl) : { ok: false, cartridge: "oa.zealot.verify.v3.8", label: "OFFLINE" as const, confidence: 0, allowStop: true, latencyMs: 0 }
      s1TotalMs += ver.latencyMs
      const allowStop = (ver.allowStop && !hasFailedCheck) || round >= input.flags.maxRounds
      const directive = hasFailedCheck ? `Last check '${wm.lastVerification!.command}' exited ${wm.lastVerification!.exitCode}. Fix the failing code and re-run verification before stopping.` : ver.directive
      renderer.s1Verify({ round, latencyMs: ver.latencyMs, label: hasFailedCheck ? "FAILED" : ver.label, allowStop, totalSec: (performance.now() - tStart) / 1000, s1TotalMs, dragoonTotalMs, tokPerSec: lastTps })
      if (allowStop) break
      wm = { ...wm, consecToolErrors: 0, verifyDirective: directive }
    }

    const totalMs = performance.now() - tStart
    const wmTokens = compileMicroContext(wm).tokens
    const kvCacheHitPct = r2PromptToks > 0 ? Number(((r2CachedToks / r2PromptToks) * 100).toFixed(1)) : 0
    renderer.done({ ok: true, rounds: wm.round, totalMs: Number(totalMs.toFixed(1)), s1Ms: Number(s1TotalMs.toFixed(1)), s1PrefetchMs: Number(s1PrefetchMs.toFixed(1)), dragoonMs: Number(dragoonTotalMs.toFixed(1)), fillerCalls, wmTokens, kvCacheHitPct, duplicateAttempts, prefetchedFiles, answer: finalAnswer })
    return { ok: true, answer: finalAnswer, rounds: wm.round, fillerCalls, s1Ms: s1TotalMs, s1PrefetchMs, dragoonMs: dragoonTotalMs, totalMs, wmTokens, kvCacheHitPct, duplicateAttempts, prefetchedFiles }
  })

export async function runMain(argv: ReadonlyArray<string>): Promise<number> {
  const flags = parseFlags(argv)
  if (flags.help) { process.stdout.write(`${HELP_TEXT}\n`); return 0 }
  if (flags.prompt) { const res = await Effect.runPromise(runAgentTurn({ prompt: flags.prompt, flags })); return res.ok ? 0 : 1 }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "› " })
  const history: Array<TurnMemo> = []
  process.stdout.write("○ z1 · REPL mode (/help, /reset, /exit)\n")
  if (process.stdin.isTTY) rl.prompt()
  try {
    for await (const raw of rl) {
      const line = raw.trim()
      if (line === "/exit" || line === "/quit") break
      if (line === "/reset") { history.length = 0; process.stdout.write("○ z1 · history cleared\n") }
      else if (line === "/help") process.stdout.write(`${HELP_TEXT}\n`)
      else if (line) {
        const res = await Effect.runPromise(runAgentTurn({ prompt: line, flags, recentTurns: history }))
        history.push({ user: line, assistant: res.answer })
        if (history.length > 3) history.shift()
      }
      if (process.stdin.isTTY) rl.prompt()
    }
  } finally { rl.close() }
  return 0
}
