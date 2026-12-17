import fs from "node:fs"
import path from "node:path"
import { Tool } from "../engine/pluginContract.ts"
import { Effect, Schema } from "effect"
import { PersistentAgentFileStore } from "../agentStores.ts"
import {
  buildMaskedObservationStub,
  CLOUD_OBS_MASK_COOLDOWN_TURNS,
  CLOUD_OBS_MASK_KEEP_RECENT,
  isAllowedExtraPrefix,
  obsMaskBreakEven,
  PSIONIC_OBS_MASK_COOLDOWN_TURNS,
  PSIONIC_OBS_MASK_KEEP_RECENT,
  psionicObsMaskBreakEven,
  psionicObsMaskMinBytes,
  shouldTriggerCloudObsMask,
  shouldTriggerPsionicObsMask,
  estimateTextTokens,
  shrinkHeadTail,
  type CompactableMessage,
  type OaHarnessDiagnostics,
  type ToolSpillBudget
} from "../oaHarnessCore.ts"
import {
  countTextLines,
  spillOversizedToolOutput
} from "../sessionArtifacts.ts"
import { type VerifiedMemoryLedger } from "../verifiedMemory.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"
import { asRecord, type SessionHarnessState, strField } from "./pluginTypes.ts"

export const appendDeltaToContextMessage = <M extends object>(msg: M, deltaBlock: string): M => {
  if (!deltaBlock.trim()) return msg
  const rec = msg as unknown as Record<string, unknown>
  const role = rec["role"]
  const content = rec["content"]

  if (role === "tool" && Array.isArray(content) && content.length > 0) {
    const parts = [...(content as Array<Record<string, unknown>>)]
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]!
      if (part["type"] !== "tool-result") continue
      const resVal = part["result"]
      if (typeof resVal === "string") {
        parts[i] = { ...part, result: `${resVal}\n\n${deltaBlock}` }
      } else if (typeof resVal === "object" && resVal !== null) {
        const resRec = resVal as Record<string, unknown>
        if (resRec["type"] === "text" && typeof resRec["value"] === "string") {
          parts[i] = {
            ...part,
            result: { ...resRec, value: `${resRec["value"]}\n\n${deltaBlock}` }
          }
        } else if (resRec["type"] === "content" && Array.isArray(resRec["value"])) {
          parts[i] = {
            ...part,
            result: {
              ...resRec,
              value: [...(resRec["value"] as Array<unknown>), { type: "text", text: `\n\n${deltaBlock}` }]
            }
          }
        } else {
          const base = extractTextFromResultValue(resVal).text
          parts[i] = {
            ...part,
            result: { type: "text", value: base ? `${base}\n\n${deltaBlock}` : deltaBlock }
          }
        }
      } else {
        parts[i] = { ...part, result: { type: "text", value: deltaBlock } }
      }
      return { ...msg, content: parts } as M
    }
  }

  if (typeof content === "string") {
    return { ...msg, content: content.length > 0 ? `${content}\n\n${deltaBlock}` : deltaBlock } as M
  }
  if (Array.isArray(content)) {
    return {
      ...msg,
      content: [...content, { type: "text", text: `\n\n${deltaBlock}` }]
    } as M
  }
  return msg
}

export const buildContextCheckpointMessage = <M extends object>(checkpointText: string, templateMsg?: M): M => {
  const rec = templateMsg ? asRecord(templateMsg) : {}
  if (typeof rec["content"] === "string") {
    return { role: "user", content: checkpointText } as unknown as M
  }
  return {
    role: "user",
    content: [{ type: "text", text: checkpointText }]
  } as unknown as M
}

export const extractMessagePrimaryText = (msg: unknown): string => {
  const rec = asRecord(msg)
  const c = rec["content"]
  if (typeof c === "string") return c
  if (Array.isArray(c)) {
    return c
      .map((p) => {
        const pr = asRecord(p)
        return typeof pr["text"] === "string" ? pr["text"] : ""
      })
      .join("\n")
  }
  return ""
}

export const findLastContextTailMessageIndex = (messages: ReadonlyArray<unknown>): number => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const rec = asRecord(messages[i])
    if (rec["role"] === "user" || rec["role"] === "tool") return i
  }
  return messages.length > 0 ? messages.length - 1 : -1
}

export interface ReplaceOversizedSpillContext {
  readonly sessionId: string
  readonly callId: string
  readonly toolName?: string | undefined
  readonly sessionsRoot: string
  readonly maxQuotaBytes?: number | undefined
  readonly diagnostics?: OaHarnessDiagnostics | undefined
}

export interface SpillChunkOutcome {
  readonly text: string
  readonly spilledPath?: string | undefined
  readonly originalBytes?: number | undefined
  readonly originalLines?: number | undefined
}

export const boundLinesAndCharsInline = (rawText: string, targetChars: number, targetLines: number): string => {
  let bounded = rawText
  if (targetLines > 0) {
    const lines = bounded.split("\n")
    if (lines.length > targetLines) {
      const headLines = Math.max(4, Math.floor(targetLines * 0.4))
      const tailLines = Math.max(4, targetLines - headLines)
      const omitted = Math.max(0, lines.length - headLines - tailLines)
      bounded = `${lines.slice(0, headLines).join("\n")}\n... [trimmed tool output: omitted ${omitted.toLocaleString("en-US")} lines (${lines.length.toLocaleString("en-US")} lines total)] ...\n${lines.slice(lines.length - tailLines).join("\n")}`
    }
  }
  if (bounded.length > targetChars) {
    bounded = shrinkHeadTail(bounded, targetChars, "trimmed tool output")
  }
  return bounded
}

export const spillAndTruncateChunk = (
  rawText: string,
  targetChars: number,
  targetLines: number,
  spillCtx?: ReplaceOversizedSpillContext,
  partSuffix = ""
): SpillChunkOutcome => {
  if (!spillCtx) {
    return {
      text: boundLinesAndCharsInline(rawText, targetChars, targetLines),
      originalBytes: Buffer.byteLength(rawText, "utf8"),
      originalLines: countTextLines(rawText)
    }
  }
  try {
    const spilled = spillOversizedToolOutput({
      sessionId: spillCtx.sessionId,
      callId: partSuffix ? `${spillCtx.callId}_${partSuffix}` : spillCtx.callId,
      toolName: spillCtx.toolName,
      rawText,
      targetChars,
      targetLines,
      sessionsRoot: spillCtx.sessionsRoot,
      maxQuotaBytes: spillCtx.maxQuotaBytes
    })
    if (spillCtx.diagnostics) {
      spillCtx.diagnostics.spilledToolOutputs += 1
      spillCtx.diagnostics.spilledToolOutputBytes += spilled.storedBytes
    }
    return {
      text: spilled.truncatedText,
      spilledPath: spilled.spillPath,
      originalBytes: spilled.totalBytes,
      originalLines: spilled.totalLines
    }
  } catch {
    return {
      text: boundLinesAndCharsInline(rawText, targetChars, targetLines),
      originalBytes: Buffer.byteLength(rawText, "utf8"),
      originalLines: countTextLines(rawText)
    }
  }
}

export const isChunkOversized = (text: string, spillBudget: ToolSpillBudget): boolean =>
  text.length > spillBudget.thresholdChars ||
  Buffer.byteLength(text, "utf8") > spillBudget.thresholdChars ||
  countTextLines(text) > spillBudget.thresholdLines

export const stampToolResultTruncatedMeta = (
  result: Tool.Result,
  truncated: boolean,
  extra?: Partial<Pick<SpillChunkOutcome, "spilledPath" | "originalBytes" | "originalLines">>
): Tool.Result => ({
  ...result,
  metadata: {
    ...asRecord(result.metadata),
    truncated,
    ...(extra?.spilledPath ? { spilledPath: extra.spilledPath } : {}),
    ...(extra?.originalBytes !== undefined ? { originalBytes: extra.originalBytes } : {}),
    ...(extra?.originalLines !== undefined ? { originalLines: extra.originalLines } : {})
  }
})

export const readCompleteShellSourceIfAvailable = (result: Tool.Result): string | null => {
  const outRec = asRecord(result.output)
  const metaRec = asRecord(result.metadata)
  const rawPath = strField(outRec, "outputPath", "file") || strField(metaRec, "outputPath", "file")
  if (!rawPath) return null
  try {
    const st = fs.statSync(rawPath)
    if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) return null
    return fs.readFileSync(rawPath, "utf8")
  } catch {
    return null
  }
}

export const replaceOversizedToolResult = (
  result: Tool.Result,
  spillBudget: ToolSpillBudget,
  spillCtx?: ReplaceOversizedSpillContext
): { readonly result: Tool.Result; readonly truncated: boolean } => {
  const { targetChars, targetLines } = spillBudget
  const fullShellSource = spillCtx ? readCompleteShellSourceIfAvailable(result) : null
  if (typeof result.content === "string" && isChunkOversized(result.content, spillBudget)) {
    const out = spillAndTruncateChunk(fullShellSource ?? result.content, targetChars, targetLines, spillCtx)
    return {
      result: stampToolResultTruncatedMeta({ ...result, content: out.text }, true, out),
      truncated: true
    }
  }
  if (Array.isArray(result.content)) {
    const parts = result.content
    let changed = false
    let usedFullShellSource = false
    let firstSpillMeta: SpillChunkOutcome | undefined
    const next = parts.map((part, idx) => {
      if (part.type === "text" && isChunkOversized(part.text, spillBudget)) {
        changed = true
        const rawSource =
          !usedFullShellSource && fullShellSource && fullShellSource.length >= part.text.length
            ? ((usedFullShellSource = true), fullShellSource)
            : part.text
        const out = spillAndTruncateChunk(
          rawSource,
          targetChars,
          targetLines,
          spillCtx,
          parts.length > 1 && idx > 0 ? `p${idx}` : ""
        )
        if (!firstSpillMeta) firstSpillMeta = out
        return {
          ...part,
          text: out.text
        }
      }
      return part
    })
    if (changed) {
      return {
        result: stampToolResultTruncatedMeta({ ...result, content: next }, true, firstSpillMeta),
        truncated: true
      }
    }
  }
  if (typeof result.output === "string" && isChunkOversized(result.output, spillBudget)) {
    const out = spillAndTruncateChunk(fullShellSource ?? result.output, targetChars, targetLines, spillCtx)
    return {
      result: stampToolResultTruncatedMeta({ ...result, output: out.text }, true, out),
      truncated: true
    }
  }
  return { result, truncated: false }
}

export const extractTextFromResultValue = (val: unknown): { readonly text: string; readonly isError: boolean } => {
  if (typeof val !== "object" || val === null) {
    return { text: typeof val === "string" ? val : "", isError: false }
  }
  const rec = val as Record<string, unknown>
  const type = rec["type"]
  const inner = rec["value"]
  if (type === "error") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: true }
  }
  if (type === "text") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: false }
  }
  if (type === "json") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: false }
  }
  if (type === "content" && Array.isArray(inner)) {
    const chunks: Array<string> = []
    for (const item of inner) {
      if (typeof item === "object" && item !== null && (item as Record<string, unknown>)["type"] === "text") {
        const t = (item as Record<string, unknown>)["text"]
        if (typeof t === "string") chunks.push(t)
      }
    }
    return { text: chunks.join("\n"), isError: false }
  }
  return { text: "", isError: false }
}

export const convertSessionMessagesToCompactable = (
  messages: ReadonlyArray<unknown>
): Array<CompactableMessage> => {
  const out: Array<CompactableMessage> = []
  for (const raw of messages) {
    const msg = raw as unknown as Record<string, unknown>
    const role = msg["role"]
    const content = msg["content"]
    if (role === "user") {
      const texts: Array<string> = []
      if (typeof content === "string") texts.push(content)
      else if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "text" && typeof rec["text"] === "string") texts.push(rec["text"])
        }
      }
      out.push({ role: "user", text: texts.join("\n") })
    } else if (role === "assistant") {
      const texts: Array<string> = []
      const calls: Array<{ readonly name: string; readonly args: string }> = []
      if (typeof content === "string") texts.push(content)
      else if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "text" && typeof rec["text"] === "string") {
            texts.push(rec["text"])
          } else if (rec["type"] === "tool-call") {
            const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
            let args = ""
            try {
              args = typeof rec["input"] === "string" ? rec["input"] : JSON.stringify(rec["input"] ?? {})
            } catch {
              args = ""
            }
            calls.push({ name, args })
          }
        }
      }
      out.push({ role: "assistant", text: texts.join("\n"), toolCalls: calls })
    } else if (role === "tool") {
      const results: Array<{ readonly name: string; readonly text: string; readonly isError: boolean }> = []
      if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "tool-result") {
            const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
            const parsed = extractTextFromResultValue(rec["result"])
            results.push({ name, text: parsed.text, isError: parsed.isError })
          }
        }
      }
      out.push({ role: "tool", text: "", toolResults: results })
    }
  }
  return out
}

export const estimateMessageChars = (msg: unknown): number => {
  try {
    return JSON.stringify(msg).length
  } catch {
    return 128
  }
}

export interface ObsMaskContextOptions {
  readonly cacheCPct: number
  readonly providerID: string
  readonly activeCtxTokens: number
  readonly extraPromptChars: number
  readonly onlyReapplyExisting?: boolean | undefined
}

/**
 * Applies Break-Even Epoch Observation Masking (`2508.21433` + `2611.22238`) in place on
 * `messages` before a model request, using `state.maskedCallStubs` so previously masked
 * tool results stay byte-identical across subsequent turns.
 *
 * For `psionic` (local KV + shortconv prefix cache, `#14224`):
 *   - Keeps the last `keepM = 6` tool-result turns intact so multi-file editing never re-reads.
 *   - Stays strictly append-only below 80% of `activeCtxTokens`.
 *   - Enforces `>= 10` turn cooldown between mask epochs, `>= 24 KiB` batch reclaim at 32K,
 *     and a local prefill break-even gate requiring reclaimed tokens >= 25% of invalidated prefix.
 */
export const applyStickyBreakEvenObsMask = <M extends object>(
  messages: Array<M>,
  state: SessionHarnessState,
  opts: ObsMaskContextOptions
): number => {
  const isPsionic = opts.providerID === PSIONIC_PROVIDER_ID
  const isLocalCloudMode = !isPsionic && opts.cacheCPct >= 100
  const keepM = isPsionic
    ? PSIONIC_OBS_MASK_KEEP_RECENT
    : isLocalCloudMode
      ? 2
      : CLOUD_OBS_MASK_KEEP_RECENT
  const epochThresh = isPsionic
    ? psionicObsMaskMinBytes(opts.activeCtxTokens)
    : isLocalCloudMode
      ? 4096
      : 12_288
  const minBlk = 512

  // First re-apply any previously masked callIds so the masked prefix stays byte-identical.
  const toolMsgIndices: Array<number> = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as unknown as Record<string, unknown>
    if (m["role"] !== "tool" || !Array.isArray(m["content"])) continue
    toolMsgIndices.push(i)
    const parts = m["content"] as Array<Record<string, unknown>>
    let mutated = false
    const nextParts = parts.map((p) => {
      if (p["type"] !== "tool-result") return p
      const callId = typeof p["id"] === "string" ? p["id"] : ""
      const cachedStub = callId ? state.maskedCallStubs.get(callId) : undefined
      if (!cachedStub) return p
      mutated = true
      return {
        ...p,
        result: { type: "text", value: cachedStub }
      }
    })
    if (mutated) {
      messages[i] = { ...messages[i]!, content: nextParts } as M
    }
  }

  const totTr = toolMsgIndices.length
  if (opts.onlyReapplyExisting || totTr <= keepM) return 0

  if (isPsionic) {
    // Cooldown guard: never commit another KV-invalidating mask epoch within 10 turns (#14224).
    if (state.contextTurnCount - state.lastObsMaskTurn < PSIONIC_OBS_MASK_COOLDOWN_TURNS) {
      return 0
    }
    // Strictly append-only until estimated prompt tokens exceed 80% of activeCtxTokens.
    let msgChars = 0
    for (let i = 0; i < messages.length; i++) {
      msgChars += estimateMessageChars(messages[i]!)
    }
    const estPromptTokens = estimateTextTokens(opts.extraPromptChars + msgChars)
    if (!shouldTriggerPsionicObsMask(estPromptTokens, opts.activeCtxTokens)) {
      return 0
    }
  } else if (!isLocalCloudMode) {
    // Conservative cloud remaining-turns gate (`fd030ccc1b`): never bust a warm cloud cache
    // on short trajectories (< 8 tool-result turns) where remaining turns cannot amortize (1-c)*S.
    if (totTr < 8) {
      return 0
    }
    // Cooldown guard: never mask repeatedly across consecutive synthesis turns.
    if (state.contextTurnCount - state.lastObsMaskTurn < CLOUD_OBS_MASK_COOLDOWN_TURNS) {
      return 0
    }
    // Context-pressure gate: never wipe retrieved tool outputs (e.g. chat lists/dumps)
    // on a 200K–1M context cloud model while total prompt utilization is low.
    let msgChars = 0
    for (let i = 0; i < messages.length; i++) {
      msgChars += estimateMessageChars(messages[i]!)
    }
    const estPromptTokens = estimateTextTokens(opts.extraPromptChars + msgChars)
    if (!shouldTriggerCloudObsMask(estPromptTokens, opts.activeCtxTokens)) {
      return 0
    }
  }

  const maskMsgIndices = toolMsgIndices.slice(0, totTr - keepM)
  let unmaskedBytes = 0
  let reclaimedBytes = 0
  let firstMutMsgIdx = -1
  const pendingMasks: Array<{
    readonly msgIdx: number
    readonly partIdx: number
    readonly callId: string
    readonly stub: string
  }> = []

  for (const msgIdx of maskMsgIndices) {
    const m = messages[msgIdx] as unknown as Record<string, unknown>
    const parts = m["content"] as Array<Record<string, unknown>>
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi]!
      if (p["type"] !== "tool-result") continue
      const callId = typeof p["id"] === "string" ? p["id"] : `${msgIdx}:${pi}`
      if (state.maskedCallStubs.has(callId)) continue
      const name = typeof p["name"] === "string" ? p["name"] : "tool"
      const parsed = extractTextFromResultValue(p["result"])
      if (parsed.text.length <= minBlk || parsed.text.startsWith("[Observation masked:")) continue
      if (firstMutMsgIdx < 0) firstMutMsgIdx = msgIdx
      const stub = buildMaskedObservationStub(name, parsed.text, parsed.isError)
      unmaskedBytes += parsed.text.length
      reclaimedBytes += Math.max(0, parsed.text.length - stub.length)
      pendingMasks.push({
        msgIdx,
        partIdx: pi,
        callId,
        stub
      })
    }
  }

  if (unmaskedBytes < epochThresh || firstMutMsgIdx < 0 || pendingMasks.length === 0) {
    return 0
  }

  let invalidatedBytes = 0
  for (let i = firstMutMsgIdx; i < messages.length; i++) {
    invalidatedBytes += estimateMessageChars(messages[i]!)
  }

  if (isPsionic) {
    if (!psionicObsMaskBreakEven(reclaimedBytes, invalidatedBytes)) {
      return 0
    }
  } else {
    const suffixBytes = Math.max(0, invalidatedBytes - unmaskedBytes)
    const estR = isLocalCloudMode ? 16 : 6
    if (!obsMaskBreakEven(unmaskedBytes, suffixBytes, estR, opts.cacheCPct)) {
      return 0
    }
  }

  // Commit the epoch masks into both the request messages and sticky session map.
  if (isPsionic || !isLocalCloudMode) {
    state.lastObsMaskTurn = state.contextTurnCount
  }
  const byMsg = new Map<number, Map<number, string>>()
  for (const pm of pendingMasks) {
    state.maskedCallStubs.set(pm.callId, pm.stub)
    let inner = byMsg.get(pm.msgIdx)
    if (!inner) {
      inner = new Map()
      byMsg.set(pm.msgIdx, inner)
    }
    inner.set(pm.partIdx, pm.stub)
  }

  for (const [msgIdx, partMap] of byMsg) {
    const m = messages[msgIdx] as unknown as Record<string, unknown>
    const parts = m["content"] as Array<Record<string, unknown>>
    const nextParts = parts.map((p, idx) => {
      const stub = partMap.get(idx)
      if (!stub) return p
      return {
        ...p,
        result: { type: "text", value: stub }
      }
    })
    messages[msgIdx] = { ...messages[msgIdx]!, content: nextParts } as M
  }

  return pendingMasks.length
}

export const extractLastAssistantTextFromContext = (items: ReadonlyArray<unknown>): string => {
  for (let i = items.length - 1; i >= 0; i--) {
    const entry = asRecord(items[i])
    if (entry["type"] === "assistant" || entry["role"] === "assistant") {
      const parts = Array.isArray(entry["parts"])
        ? entry["parts"]
        : Array.isArray(entry["content"])
          ? entry["content"]
          : []
      const chunks: Array<string> = []
      for (const p of parts) {
        const rec = asRecord(p)
        if (typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
          chunks.push(rec["text"])
        }
      }
      if (chunks.length === 0 && typeof entry["text"] === "string") {
        chunks.push(entry["text"])
      }
      const joined = chunks.join("\n").trim()
      if (joined.length > 0) return joined
    }
  }
  return ""
}

export const buildVerifiedMemoryTools = (
  ledger: VerifiedMemoryLedger,
  getCwd: () => string
): ReadonlyArray<Tool.Info<any, any>> => {
  const scopeSchema = Schema.Literals(["user", "project", "session"] as const)
  const reasonSchema = Schema.Literals(["correction", "update", "resolve"] as const)

  return [
    {
      name: "memory_remember",
      description:
        "Store a verified durable fact in the SHA-256 hash-chained OpenAgents memory ledger. Refuses API keys, tokens, and secrets.",
      input: Schema.Struct({
        key: Schema.String,
        value: Schema.String,
        scope: Schema.optional(scopeSchema)
      }),
      execute: (input: { readonly key: string; readonly value: string; readonly scope?: "user" | "project" | "session" | undefined }, toolCtx) =>
        Effect.sync(() => {
          const receipt = ledger.remember({
            key: input.key,
            value: input.value,
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Stored memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)})${receipt.conflict ? " [CONFLICT: value differed from previous entry — confirm and call memory_revise(reason='resolve')]" : ""}.`
                  : `MemoryRemember failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_revise",
      description:
        "Revise an existing verified memory fact with an explicit reason (`correction`, `update`, or `resolve` to settle a conflict).",
      input: Schema.Struct({
        key: Schema.String,
        value: Schema.String,
        reason: Schema.optional(reasonSchema),
        scope: Schema.optional(scopeSchema)
      }),
      execute: (
        input: {
          readonly key: string
          readonly value: string
          readonly reason?: "correction" | "update" | "resolve" | undefined
          readonly scope?: "user" | "project" | "session" | undefined
        },
        toolCtx
      ) =>
        Effect.sync(() => {
          const receipt = ledger.revise({
            key: input.key,
            value: input.value,
            reason: input.reason ?? "update",
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Revised memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)}).`
                  : `MemoryRevise failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_forget",
      description:
        "Cryptographically zero-overwrite and tombstone a verified memory fact across the hash-chained ledger.",
      input: Schema.Struct({
        key: Schema.String,
        scope: Schema.optional(scopeSchema)
      }),
      execute: (input: { readonly key: string; readonly scope?: "user" | "project" | "session" | undefined }, toolCtx) =>
        Effect.sync(() => {
          const receipt = ledger.forget({
            key: input.key,
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Forgot and zero-overwrote memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)}).`
                  : `MemoryForget failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_search",
      description: "Search active verified facts in the SHA-256 hash-chained memory ledger.",
      input: Schema.Struct({
        query: Schema.String,
        limit: Schema.optional(Schema.Number)
      }),
      execute: (input: { readonly query: string; readonly limit?: number | undefined }, toolCtx) =>
        Effect.sync(() => {
          const res = ledger.search(input.query, {
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID,
            limit: input.limit
          })
          if (!res.ok) {
            return {
              content: [{ type: "text" as const, text: `MemorySearch failed closed: ${res.error ?? "chain error"}` }]
            }
          }
          if (res.matches.length === 0) {
            return { content: [{ type: "text" as const, text: "No matching verified memory facts." }] }
          }
          const lines = res.matches.map(
            (f) => `- [${f.scope}] ${f.key} (v${f.version}): ${f.value}${f.conflict ? " [CONFLICT]" : ""}`
          )
          return { content: [{ type: "text" as const, text: lines.join("\n") }] }
        })
    }
  ]
}

export const checkMountedStoreWriteQuotaError = (input: {
  readonly tool: string
  readonly rawInput: Record<string, unknown>
  readonly cwd: string
  readonly sessionStoreFilesDir: string
  readonly sessionStoreRoot: string
  readonly personalStoreFilesDir: string
  readonly personalStoreRoot: string
  readonly storeQuotaBytes?: number | undefined
}): string | null => {
  if (input.tool !== "write" && input.tool !== "edit") return null
  const rawTarget = strField(input.rawInput, "path", "filePath", "file_path")
  if (!rawTarget) return null
  const absTarget = path.isAbsolute(rawTarget)
    ? path.resolve(rawTarget)
    : path.resolve(input.cwd, rawTarget)
  const matchedStoreRoot = isAllowedExtraPrefix(absTarget, [input.sessionStoreFilesDir])
    ? input.sessionStoreRoot
    : isAllowedExtraPrefix(absTarget, [input.personalStoreFilesDir])
      ? input.personalStoreRoot
      : null
  if (!matchedStoreRoot) return null

  const store = new PersistentAgentFileStore({
    storeRoot: matchedStoreRoot,
    quotaBytes: input.storeQuotaBytes
  })
  try {
    const rel = path.relative(store.filesDir, absTarget).replace(/\\/g, "/")
    let projectedBytes = 0
    if (input.tool === "write") {
      const content = typeof input.rawInput["content"] === "string" ? input.rawInput["content"] : ""
      projectedBytes = Buffer.byteLength(content, "utf8")
    } else {
      const oldStr = strField(input.rawInput, "oldString", "old_string")
      const newStr = strField(input.rawInput, "newString", "new_string")
      const curBytes = fs.existsSync(absTarget) ? fs.statSync(absTarget).size : 0
      projectedBytes = Math.max(
        0,
        curBytes - Buffer.byteLength(oldStr, "utf8") + Buffer.byteLength(newStr, "utf8")
      )
    }
    const q = store.checkQuotaForWrite(rel, projectedBytes)
    if (!q.allowed) {
      return `Refused: store write to '${rel}' (${projectedBytes.toLocaleString("en-US")} bytes) exceeds store quota (${q.quotaBytes.toLocaleString("en-US")} bytes; projected=${q.projectedBytes.toLocaleString("en-US")}).`
    }
    return null
  } finally {
    store.close()
  }
}
