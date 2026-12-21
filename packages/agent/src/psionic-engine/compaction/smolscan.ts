import * as Effect from "effect/Effect"
import { isCompactionImmuneMessage, repairToolPairInvariants } from "./boundaries.ts"
import { planProgressiveShakeCompaction } from "./shake.ts"
import {
  MAX_NOTE_CHARS,
  SMOLSCAN_LEDGER_OPEN_TAG,
  SMOLSCAN_MAX_DEFAULT_TARGET_TOKENS,
  SMOLSCAN_MAX_OUTPUT_TOKENS,
  SMOLSCAN_TIMEOUT_MS,
  buildDeterministicSessionLedger,
  formatDeterministicSessionLedger,
  normalizeCrockfordKey,
  partitionHistoryIntoSmolscanCells,
  type DeterministicSessionLedger,
  type SmolscanAssemblyResult,
  type SmolscanCell,
  type SmolscanCompactionOptions,
  type SmolscanCompactionResult,
  type SmolscanKeepMark,
  type SmolscanMarkCallerInput,
  type SmolscanPartitionResult
} from "./smolscanLedger.ts"
import {
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  estimateHistoryChars,
  estimateHistoryTokens,
  isSingleSlotLocalEndpointLike,
  resolveModelContextWindowTokens,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings,
  type ScoredHistoryChunk
} from "./types.ts"
export * from "./smolscanLedger.ts"
function unescapeQuotedMarkNote(raw: string): string {
  let out = ""
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1]!
      out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next
      i += 1
      continue
    }
    if (ch === "\\" && i + 1 === raw.length) break
    out += ch
  }
  return out
}
export function parseSmolscanKeepMarks(
  rawOutput: string,
  validKeys: ReadonlySet<string>
): Map<string, SmolscanKeepMark> {
  const marks = new Map<string, SmolscanKeepMark>()
  if (!rawOutput || validKeys.size === 0) return marks
  let cleaned = rawOutput.replace(/<think>[\s\S]*?<\/think>/gi, "")
  if (/<think>/i.test(cleaned)) cleaned = cleaned.replace(/<think>/gi, "")
  const lines = cleaned.split(/\r?\n/)
  let idx = 0
  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim()
    idx += 1
    if (trimmed.length === 0 || trimmed.startsWith("```") || trimmed.startsWith("#")) continue
    const match = /^([0-9a-zA-Z]{6})(?:\s*=\s*([\s\S]*))?$/.exec(trimmed.replace(/^[-*•]\s+/, ""))
    if (!match) continue
    const key = normalizeCrockfordKey(match[1]!)
    if (!key || !validKeys.has(key)) continue
    const rhs = match[2]
    if (rhs === undefined || rhs.trim().length === 0) {
      marks.set(key, { key, action: "keep_verbatim" })
      continue
    }
    const trimmedRhs = rhs.trim()
    const quoteChar = trimmedRhs[0] === '"' || trimmedRhs[0] === "'" ? trimmedRhs[0] : undefined
    let noteText = ""
    if (quoteChar) {
      let buffer = trimmedRhs.slice(1)
      const findClosingQuote = (segment: string): number => {
        for (let i = 0; i < segment.length; i++) {
          if (segment[i] === "\\") {
            i += 1
            continue
          }
          if (segment[i] === quoteChar) return i
        }
        return -1
      }
      const closeIdx = findClosingQuote(buffer)
      if (closeIdx >= 0) {
        buffer = buffer.slice(0, closeIdx)
      } else {
        const acc = [buffer]
        while (idx < lines.length) {
          const nextLine = lines[idx]!
          const maybeKeyMatch = /^([0-9a-zA-Z]{6})(?:\s*=|\s*$)/.exec(
            nextLine.trim().replace(/^[-*•]\s+/, "")
          )
          if (maybeKeyMatch) {
            const k = normalizeCrockfordKey(maybeKeyMatch[1]!)
            if (k && validKeys.has(k)) break
          }
          idx += 1
          const nextClose = findClosingQuote(nextLine)
          if (nextClose >= 0) {
            acc.push(nextLine.slice(0, nextClose))
            break
          }
          acc.push(nextLine)
          if (acc.join("\n").length >= MAX_NOTE_CHARS + 64) break
        }
        buffer = acc.join("\n")
      }
      noteText = unescapeQuotedMarkNote(buffer).trim()
    } else {
      noteText = trimmedRhs
    }
    const boundedNote = noteText.slice(0, MAX_NOTE_CHARS).trim()
    marks.set(
      key,
      boundedNote.length === 0
        ? { key, action: "keep_verbatim" }
        : { key, action: "keep_note", note: boundedNote }
    )
  }
  return marks
}
export function buildSmolscanMarkerPrompts<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(input: {
  readonly cells: ReadonlyArray<SmolscanCell<TMessage>>
  readonly targetTokens: number
  readonly focus?: string | undefined
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  const systemPrompt = [
    "You are Smolscan, a precision context-selection pass for a coding agent.",
    "A separate deterministic Session Ledger ALREADY preserves every touched file path, verification/git command outcome, issue number, and recovery pointer.",
    "Review the numbered base32 cells below and output ONLY the cells worth retaining for the active task:",
    "- Output `<key>` on its own line to keep a cell verbatim (use sparingly for cells containing critical active code, exact stack traces, or user requirements).",
    `- Output \`<key>="<concise note>"\` (max ${MAX_NOTE_CHARS} chars) to replace a cell with its distilled architectural decision, root cause, or constraint.`,
    "- Omit `<key>` completely for superseded exploration, noisy logs, or routine steps already covered by the Session Ledger.",
    'Output ONLY `<key>` or `<key>="<note>"` lines — zero prose, zero markdown fences.'
  ].join("\n")
  const cellLines = input.cells.map(
    (c) =>
      `[${c.key}] turn=${c.turnIndex} kind=${c.kind} tok=${c.tokens} tools=${c.toolRecordCount}${c.immune ? " immune=true" : ""} :: ${c.anchorDigest}`
  )
  const userPrompt = [
    input.focus
      ? `Active focus: ${input.focus.slice(0, 400)}`
      : "Active focus: continue current engineering task",
    `Target post-compaction token budget: <= ${input.targetTokens} tokens.`,
    "",
    "Historical cells:",
    ...cellLines
  ].join("\n")
  return { systemPrompt, userPrompt }
}
function compactOversizedToolOutputsInCell<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>,
  maxToolChars = 1_200
): ReadonlyArray<TMessage> {
  return messages.map((msg) => {
    if (msg.role !== "tool" || msg.content.length <= maxToolChars) return msg
    const head = msg.content.slice(0, Math.floor(maxToolChars * 0.65)).trimEnd()
    const tail = msg.content.slice(-Math.floor(maxToolChars * 0.25)).trimStart()
    return {
      ...msg,
      content: `${head}\n...[smolscan trimmed ${msg.content.length - head.length - tail.length} chars; see <smolscan_session_ledger> recovery pointers]...\n${tail}`
    } as TMessage
  })
}
export function assembleSmolscanCompactedHistory<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(input: {
  readonly history: ReadonlyArray<TMessage>
  readonly partition: SmolscanPartitionResult<TMessage>
  readonly ledger: DeterministicSessionLedger
  readonly marks: ReadonlyMap<string, SmolscanKeepMark>
  readonly targetTokens: number
  readonly focus?: string | undefined
}): SmolscanAssemblyResult<TMessage> {
  const beforeMessages = input.history.length
  const beforeTokens = estimateHistoryTokens(input.history)
  const ledgerMessage = {
    role: "user",
    content: formatDeterministicSessionLedger(input.ledger, { focus: input.focus })
  } as TMessage
  const { cells, activeTurnMessages } = input.partition
  if (cells.length === 0) {
    const passthrough = repairToolPairInvariants(input.history)
    return {
      compactedMessages: passthrough,
      ledgerMessage,
      beforeMessages,
      afterMessages: passthrough.length,
      beforeTokens,
      afterTokens: estimateHistoryTokens(passthrough),
      cellsTotal: 0,
      cellsKeptVerbatim: 0,
      cellsNoted: 0,
      cellsDropped: 0
    }
  }
  type CellDisposition =
    | { readonly state: "verbatim"; readonly messages: ReadonlyArray<TMessage> }
    | { readonly state: "note"; readonly note: string }
    | { readonly state: "drop" }
  const dispositions: Array<CellDisposition> = cells.map((cell) => {
    if (cell.immune) return { state: "verbatim", messages: cell.messages }
    const mark = input.marks.get(cell.key)
    if (!mark) return { state: "drop" }
    return mark.action === "keep_verbatim"
      ? { state: "verbatim", messages: cell.messages }
      : { state: "note", note: mark.note }
  })
  const buildCandidateMessages = (): Array<TMessage> => {
    const assembled: Array<TMessage> = [ledgerMessage]
    let dropStartTurn: number | undefined
    let dropEndTurn: number | undefined
    let dropCount = 0
    let pendingNotes: Array<string> = []
    const flushDropsAndNotes = () => {
      const blocks: Array<string> = []
      if (dropCount > 0 && dropStartTurn !== undefined && dropEndTurn !== undefined) {
        const turnRange =
          dropStartTurn === dropEndTurn
            ? `turn ${dropStartTurn}`
            : `turns ${dropStartTurn}–${dropEndTurn}`
        blocks.push(
          `[Smolscan folded ${turnRange} (${dropCount} exploratory cell${dropCount === 1 ? "" : "s"} omitted; see ${SMOLSCAN_LEDGER_OPEN_TAG} recovery pointers to read full output)]`
        )
        dropStartTurn = undefined
        dropEndTurn = undefined
        dropCount = 0
      }
      if (pendingNotes.length > 0) {
        blocks.push(`<smolscan_kept_notes>\n${pendingNotes.join("\n")}\n</smolscan_kept_notes>`)
        pendingNotes = []
      }
      if (blocks.length > 0)
        assembled.push({ role: "user", content: blocks.join("\n\n") } as TMessage)
    }
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!
      const disp = dispositions[i]!
      if (disp.state === "drop") {
        if (pendingNotes.length > 0) flushDropsAndNotes()
        if (dropStartTurn === undefined) dropStartTurn = cell.turnIndex
        dropEndTurn = cell.turnIndex
        dropCount += 1
        continue
      }
      if (disp.state === "note") {
        if (dropCount > 0) flushDropsAndNotes()
        pendingNotes.push(`- [turn ${cell.turnIndex} · ${cell.key}] ${disp.note}`)
        continue
      }
      flushDropsAndNotes()
      assembled.push(...disp.messages)
    }
    flushDropsAndNotes()
    assembled.push(...activeTurnMessages)
    return repairToolPairInvariants(assembled)
  }
  let candidate = buildCandidateMessages()
  let candidateTokens = estimateHistoryTokens(candidate)
  if (candidateTokens > input.targetTokens) {
    for (let i = 0; i < cells.length && candidateTokens > input.targetTokens; i++) {
      const cell = cells[i]!
      const disp = dispositions[i]!
      if (!cell.immune && disp.state === "verbatim") {
        const trimmed = compactOversizedToolOutputsInCell(disp.messages, 1_200)
        if (estimateHistoryChars(trimmed) < estimateHistoryChars(disp.messages)) {
          dispositions[i] = { state: "verbatim", messages: trimmed }
          candidate = buildCandidateMessages()
          candidateTokens = estimateHistoryTokens(candidate)
        }
      }
    }
  }
  if (candidateTokens > input.targetTokens) {
    for (let i = 0; i < cells.length && candidateTokens > input.targetTokens; i++) {
      const cell = cells[i]!
      if (!cell.immune && dispositions[i]!.state === "verbatim") {
        dispositions[i] = { state: "note", note: cell.anchorDigest.slice(0, 480) }
        candidate = buildCandidateMessages()
        candidateTokens = estimateHistoryTokens(candidate)
      }
    }
  }
  if (candidateTokens > input.targetTokens) {
    for (let i = 0; i < cells.length && candidateTokens > input.targetTokens; i++) {
      if (!cells[i]!.immune && dispositions[i]!.state === "note") {
        dispositions[i] = { state: "drop" }
        candidate = buildCandidateMessages()
        candidateTokens = estimateHistoryTokens(candidate)
      }
    }
  }
  let cellsKeptVerbatim = 0
  let cellsNoted = 0
  let cellsDropped = 0
  for (const disp of dispositions) {
    if (disp.state === "verbatim") cellsKeptVerbatim += 1
    else if (disp.state === "note") cellsNoted += 1
    else cellsDropped += 1
  }
  return {
    compactedMessages: candidate,
    ledgerMessage,
    beforeMessages,
    afterMessages: candidate.length,
    beforeTokens,
    afterTokens: candidateTokens,
    cellsTotal: cells.length,
    cellsKeptVerbatim,
    cellsNoted,
    cellsDropped
  }
}
function combineAbortSignals(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`Smolscan auxiliary request timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  const onParentAbort = () => controller.abort(parentSignal?.reason ?? new Error("Aborted"))
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer)
      controller.abort(parentSignal.reason ?? new Error("Aborted"))
      return { signal: controller.signal, cleanup: () => {} }
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort)
    }
  }
}
function fallbackResolveSmolscanEndpoint(input: {
  readonly localEndpoint?: CompactionEndpointLike | undefined
  readonly forceLocalAuxiliaryCall?: boolean | undefined
}):
  | { readonly ok: true; readonly endpoint: CompactionEndpointLike }
  | { readonly ok: false; readonly reason: string } {
  if (!input.localEndpoint) return { ok: false, reason: "no_auxiliary_endpoint_available" }
  if (isSingleSlotLocalEndpointLike(input.localEndpoint) && !input.forceLocalAuxiliaryCall) {
    return { ok: false, reason: "local_single_slot_busy_fallback_to_shake" }
  }
  if (!input.forceLocalAuxiliaryCall)
    return { ok: false, reason: "no_cloud_auth_fallback_to_shake" }
  return { ok: true, endpoint: input.localEndpoint }
}
export async function requestSmolscanMarks<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  input: SmolscanMarkCallerInput<TMessage> & {
    readonly mode?: string | undefined
    readonly cloudAuth?: unknown
    readonly localEndpoint?: CompactionEndpointLike | undefined
    readonly forceLocalAuxiliaryCall?: boolean | undefined
    readonly model?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly bindings?: CompactionRuntimeBindings | undefined
  }
): Promise<
  | {
      readonly ok: true
      readonly rawMarks: string
      readonly latencyMs: number
      readonly usedModel: boolean
    }
  | { readonly ok: false; readonly reason: string; readonly latencyMs: number }
> {
  const started = Date.now()
  const timeoutMs = Math.max(250, input.timeoutMs ?? SMOLSCAN_TIMEOUT_MS)
  if (input.cells.length === 0) return { ok: true, rawMarks: "", latencyMs: 0, usedModel: false }
  const resolver =
    (input.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS).resolveSmolscanEndpoint ??
    fallbackResolveSmolscanEndpoint
  const resolved = resolver({
    mode: input.mode,
    cloudAuth: input.cloudAuth,
    localEndpoint: input.localEndpoint,
    forceLocalAuxiliaryCall: input.forceLocalAuxiliaryCall,
    model: input.model,
    env: input.env
  })
  if (!resolved.ok) return { ok: false, reason: resolved.reason, latencyMs: Date.now() - started }
  const targetEndpoint = resolved.endpoint
  const { signal, cleanup } = combineAbortSignals(timeoutMs, input.signal)
  const fetchFn = input.fetchImpl ?? globalThis.fetch
  const url = `${targetEndpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(targetEndpoint.headers ?? {})
    }
    if (targetEndpoint.apiKey) headers.authorization = `Bearer ${targetEndpoint.apiKey}`
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model: targetEndpoint.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt }
        ],
        max_tokens: SMOLSCAN_MAX_OUTPUT_TOKENS,
        temperature: 0,
        stream: false
      })
    })
    if (!response.ok) {
      return { ok: false, reason: `http_${response.status}`, latencyMs: Date.now() - started }
    }
    const body = (await response.json()) as {
      readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string | null } }>
    }
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== "string") {
      return { ok: false, reason: "empty_auxiliary_choices", latencyMs: Date.now() - started }
    }
    return { ok: true, rawMarks: content, latencyMs: Date.now() - started, usedModel: true }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - started
    }
  } finally {
    cleanup()
  }
}
export function computeSmolscanDefaultTargetTokens(
  beforeTokens: number,
  contextWindowTokens: number
): number {
  return Math.min(
    SMOLSCAN_MAX_DEFAULT_TARGET_TOKENS,
    Math.max(2_048, Math.floor(0.38 * contextWindowTokens)),
    Math.max(1_024, Math.floor(0.38 * beforeTokens))
  )
}
function buildChunksMetadataFromMessages<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>
): Array<ScoredHistoryChunk<TMessage>> {
  return messages.map((message, index) => ({
    index,
    message,
    score: 3,
    action: "keep_verbatim" as const,
    immune: isCompactionImmuneMessage(message)
  }))
}
export function runSmolscanCompaction<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  history: ReadonlyArray<TMessage>,
  options: SmolscanCompactionOptions<TMessage> = {}
): Effect.Effect<SmolscanCompactionResult<TMessage>> {
  return Effect.promise(async () => {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)
    if (beforeMessages === 0) {
      return {
        driverUsed: "smolscan",
        ledger: buildDeterministicSessionLedger([], {
          transcriptPath: options.transcriptPath,
          spillDir: options.spillDir
        }),
        compactedMessages: [],
        summary: "Nothing to compact — conversation history is empty.",
        beforeMessages: 0,
        afterMessages: 0,
        beforeTokens: 0,
        afterTokens: 0,
        usedModel: false,
        chunks: [],
        fallback: true,
        cellsTotal: 0,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }
    const effectiveWindow =
      options.contextWindowTokens ??
      (options.localEndpoint ? resolveModelContextWindowTokens(options.localEndpoint) : 128_000)
    const targetTokens =
      options.targetTokens ?? computeSmolscanDefaultTargetTokens(beforeTokens, effectiveWindow)
    const partition = partitionHistoryIntoSmolscanCells(history, { seed: options.seed })
    const ledger = buildDeterministicSessionLedger(history, {
      transcriptPath: options.transcriptPath,
      spillDir: options.spillDir
    })
    if (partition.cells.length === 0) {
      const passthrough = repairToolPairInvariants(history)
      return {
        driverUsed: "smolscan",
        ledger,
        compactedMessages: passthrough,
        summary: "History is already within the active verbatim turn.",
        beforeMessages,
        afterMessages: passthrough.length,
        beforeTokens,
        afterTokens: estimateHistoryTokens(passthrough),
        usedModel: false,
        chunks: buildChunksMetadataFromMessages(passthrough),
        fallback: false,
        cellsTotal: 0,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }
    const nonImmuneCells = partition.cells.filter((c) => !c.immune)
    const prompts = buildSmolscanMarkerPrompts({
      cells: nonImmuneCells,
      targetTokens,
      focus: options.focus
    })
    let rawMarks = ""
    let usedModel = false
    let markCallOk = true
    let failureReason = ""
    if (nonImmuneCells.length > 0) {
      if (options.markCaller) {
        const timeoutMs = Math.max(250, options.timeoutMs ?? SMOLSCAN_TIMEOUT_MS)
        const { signal, cleanup } = combineAbortSignals(timeoutMs, options.signal)
        try {
          rawMarks = await Promise.race([
            Promise.resolve(
              options.markCaller({
                systemPrompt: prompts.systemPrompt,
                userPrompt: prompts.userPrompt,
                cells: nonImmuneCells,
                targetTokens,
                focus: options.focus,
                signal
              })
            ),
            new Promise<never>((_, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(signal.reason ?? new Error("Smolscan markCaller timed out")),
                { once: true }
              )
            })
          ])
          usedModel = true
        } catch (err) {
          markCallOk = false
          failureReason = err instanceof Error ? err.message : String(err)
        } finally {
          cleanup()
        }
      } else {
        const auxResult = await requestSmolscanMarks({
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
          cells: nonImmuneCells,
          targetTokens,
          focus: options.focus,
          mode: options.mode,
          cloudAuth: options.cloudAuth,
          localEndpoint: options.localEndpoint,
          forceLocalAuxiliaryCall: options.forceLocalAuxiliaryCall,
          model: options.model,
          timeoutMs: options.timeoutMs,
          env: options.env,
          fetchImpl: options.fetchImpl,
          signal: options.signal,
          bindings: options.bindings
        })
        if (auxResult.ok) {
          rawMarks = auxResult.rawMarks
          usedModel = auxResult.usedModel
        } else {
          markCallOk = false
          failureReason = auxResult.reason
        }
      }
    }
    if (!markCallOk) {
      const shaken = planProgressiveShakeCompaction(history, {
        targetTokens,
        keepRecentRounds: 2,
        protectActiveUserPrompt: true,
        activeUserPrompt: options.focus,
        bindings: options.bindings
      })
      const fallbackMessages =
        shaken.compactedMessages.length > 0
          ? repairToolPairInvariants(shaken.compactedMessages)
          : repairToolPairInvariants(history)
      const shakenAfterTokens = estimateHistoryTokens(fallbackMessages)
      return {
        driverUsed: "shake_fallback",
        ledger,
        compactedMessages: fallbackMessages,
        summary: `Smolscan fallback to deterministic shake (${failureReason || "auxiliary unavailable"}): ${beforeTokens} → ${shakenAfterTokens} tok (stage ${shaken.stageReached}).`,
        beforeMessages,
        afterMessages: fallbackMessages.length,
        beforeTokens,
        afterTokens: shakenAfterTokens,
        usedModel: false,
        chunks: buildChunksMetadataFromMessages(fallbackMessages),
        fallback: true,
        cellsTotal: partition.cells.length,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }
    const validKeys = new Set(nonImmuneCells.map((c) => c.key))
    const parsedMarks = parseSmolscanKeepMarks(rawMarks, validKeys)
    const assembled = assembleSmolscanCompactedHistory({
      history,
      partition,
      ledger,
      marks: parsedMarks,
      targetTokens,
      focus: options.focus
    })
    return {
      driverUsed: "smolscan",
      ledger,
      compactedMessages: assembled.compactedMessages,
      summary: `Smolscan keep-mark compaction: ${beforeTokens} → ${assembled.afterTokens} tok (${assembled.cellsKeptVerbatim} verbatim, ${assembled.cellsNoted} noted, ${assembled.cellsDropped} folded; ${ledger.touchedFiles.length} files, ${ledger.commands.length} cmds in ledger).`,
      beforeMessages,
      afterMessages: assembled.afterMessages,
      beforeTokens,
      afterTokens: assembled.afterTokens,
      usedModel,
      chunks: buildChunksMetadataFromMessages(assembled.compactedMessages),
      fallback: false,
      cellsTotal: assembled.cellsTotal,
      cellsKeptVerbatim: assembled.cellsKeptVerbatim,
      cellsNoted: assembled.cellsNoted,
      cellsDropped: assembled.cellsDropped
    }
  })
}
