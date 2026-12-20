// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Quarantined non-`PsionicWire v2` streaming `<tool_call>` XML chunk normalizer (`#14338`, `#14902`, `#14957`).
 *
 * Strictly bypassed when `X-Psionic-Wire: v2` is active (`: oa-decoder` token-ID SSE frames).
 */
import {
  BARE_FUNCTION_OPEN_AT_START_RE,
  EXAMPLE_CLOSE_AT_START_RE,
  EXAMPLE_OPEN_AT_START_RE,
  findLineEnd,
  findMatchingToolCallCloseIdx,
  FUNCTION_CLOSE_TAG,
  matchBareFunctionAt,
  PARAMETER_CLOSE_TAG,
  PARAMETER_OPEN_RE,
  parseToolCallWrapperInner,
  QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO,
  scanCommonMarkFenceSpanEnd,
  scanExampleBlockEnd,
  scanHtmlCommentEnd,
  scanInlineCodeSpanEnd,
  STANDALONE_ORPHAN_THINK_RE,
  stripTrailingOrphanQwen4ThinkCloseImpl,
  THINK_CLOSE_AT_START_RE,
  THINK_OPEN_AT_START_RE,
  TOOL_CALL_CLOSE_TAG,
  TOOL_CALL_OPEN_TAG,
  TRAILING_ORPHAN_THINK_LINE_RE,
  VALID_TOOL_NAME_RE,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type Qwen4ToolParamSchemaMap
} from "./qwen4XmlEntityAndCoerce.ts"

const STREAM_HOLDBACK_PREFIX_PATTERNS: ReadonlyArray<string> = [
  "<tool_call>",
  "<function=",
  "<parameter=",
  "<!--",
  "<example>",
  "<examples>",
  "<think>",
  "<<think>",
  "<thinking>",
  "<<thinking>",
  "</think>",
  "</thinking>"
]

export function findStreamingHoldbackSuffixLength(
  text: string,
  allowLineStartOrphanThink: boolean
): number {
  let holdLen = 0

  const completeTrailingThink = TRAILING_ORPHAN_THINK_LINE_RE.exec(text)
  if (completeTrailingThink) {
    holdLen = Math.max(holdLen, text.length - completeTrailingThink.index)
  } else if (allowLineStartOrphanThink && STANDALONE_ORPHAN_THINK_RE.test(text)) {
    holdLen = Math.max(holdLen, text.length)
  } else {
    const partialNewlineThink =
      /\r?\n[ ]{0,3}(?:<(?:\/(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?[ \t]*)?)?)?)?)?)?$/i.exec(text)
    if (partialNewlineThink && partialNewlineThink[0].includes("<")) {
      holdLen = Math.max(holdLen, partialNewlineThink[0].length)
    } else if (
      allowLineStartOrphanThink &&
      /^[ ]{0,3}<(?:\/(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?[ \t]*)?)?)?)?)?$/i.test(text)
    ) {
      holdLen = Math.max(holdLen, text.length)
    }
  }

  const lastLt = text.lastIndexOf("<")
  if (lastLt !== -1 && text.length - lastLt <= 256) {
    const tailFromLt = text.slice(lastLt)
    if (!tailFromLt.includes(">") && !tailFromLt.includes("\n")) {
      if (
        /^<function(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?)?$/i.test(tailFromLt) ||
        /^<parameter(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?|\s+n(?:a(?:m(?:e(?:\s*=\s*(?:"[^"]*|'[^']*)?)?)?)?)?)?$/i.test(
          tailFromLt
        ) ||
        /^<examples?(?:\s+[^>]*)?$/i.test(tailFromLt)
      ) {
        holdLen = Math.max(holdLen, text.length - lastLt)
      }
    }
  }

  const lower = text.toLowerCase()
  for (const tag of STREAM_HOLDBACK_PREFIX_PATTERNS) {
    const maxCheck = Math.min(lower.length, tag.length - 1)
    for (let len = maxCheck; len > holdLen; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        holdLen = len
        break
      }
    }
  }

  return holdLen
}

export interface Qwen4XmlToolCallStreamDrainResult {
  readonly safeText: string
  readonly extractedCalls: ReadonlyArray<ParsedQwen4XmlToolCall>
}

export interface Qwen4XmlToolCallStreamNormalizer {
  readonly sawNativeToolCalls: () => boolean
  readonly emittedXmlToolCallsCount: () => number
  readonly hasPendingContent: () => boolean
  readonly isInXmlToolCall: () => boolean
  readonly observePassthrough: (text: string) => void
  readonly markNativeToolCalls: () => string
  readonly push: (
    contentDelta: string,
    forceFlushAll?: boolean
  ) => Qwen4XmlToolCallStreamDrainResult
  readonly flush: () => Qwen4XmlToolCallStreamDrainResult
}

export type Qwen4XmlBatchFallbackParser = (
  rawContent: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  startIndex?: number
) => ParseQwen4XmlToolCallsResult

export function createQwen4XmlToolCallStreamNormalizerImpl(
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  batchFallbackParser?: Qwen4XmlBatchFallbackParser | undefined
): Qwen4XmlToolCallStreamNormalizer {
  let pendingContent = ""
  let activeXmlMode: "none" | "tool_call" | "bare_function" = "none"
  let nativeToolCallsSeen = false
  let emittedCount = 0

  let activeFence: { readonly char: "`" | "~"; readonly len: number } | null = null
  let inHtmlComment = false
  let exampleDepth = 0
  let inThinkBlock = false
  let openInlineTicks = 0
  let curLineBuffer = ""
  let emittedVisibleProseChars = 0

  const isInsideProtectedContext = (): boolean =>
    activeFence !== null || inHtmlComment || exampleDepth > 0 || inThinkBlock

  const finalizeCompletedLineForFence = (lineWithoutLf: string): void => {
    const clean = lineWithoutLf.endsWith("\r") ? lineWithoutLf.slice(0, -1) : lineWithoutLf
    let p = 0
    let indent = 0
    while (p < clean.length && clean[p] === " " && indent < 4) {
      p += 1
      indent += 1
    }
    if (indent >= 4 || p >= clean.length) return
    const ch = clean[p]!
    if (ch !== "`" && ch !== "~") return
    let run = 0
    while (p + run < clean.length && clean[p + run] === ch) run += 1
    if (run < 3) return
    const rest = clean.slice(p + run)
    if (activeFence === null) {
      if (ch === "`" && rest.includes("`")) return
      activeFence = { char: ch, len: run }
      openInlineTicks = 0
    } else if (activeFence.char === ch && run >= activeFence.len && /^[ \t]*$/.test(rest)) {
      activeFence = null
      openInlineTicks = 0
    }
  }

  const recordEmittedSafeText = (chunk: string): void => {
    if (chunk.length === 0) return
    let i = 0
    while (i < chunk.length) {
      const ch = chunk[i]!
      if (ch === "\n") {
        if (!inHtmlComment && exampleDepth === 0 && !inThinkBlock) {
          const prevWasEmpty = curLineBuffer.trim().length === 0
          finalizeCompletedLineForFence(curLineBuffer)
          if (prevWasEmpty && activeFence === null) {
            openInlineTicks = 0
          }
        }
        curLineBuffer = ""
        if (!inThinkBlock) emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (activeFence !== null) {
        curLineBuffer += ch
        emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (inHtmlComment) {
        if (chunk.startsWith("-->", i)) {
          inHtmlComment = false
          curLineBuffer += "-->"
          emittedVisibleProseChars += 3
          i += 3
          continue
        }
        curLineBuffer += ch
        emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (ch === "`" && exampleDepth === 0 && !inThinkBlock) {
        let run = 0
        while (i + run < chunk.length && chunk[i + run] === "`") run += 1
        const linePrefixBeforeTicks = curLineBuffer
        curLineBuffer += "`".repeat(run)
        const restOfLineInChunk = chunk.slice(i + run, findLineEnd(chunk, i + run))
        const looksLikeLineStartFence =
          run >= 3 && /^[ ]{0,3}$/.test(linePrefixBeforeTicks) && !restOfLineInChunk.includes("`")
        if (!looksLikeLineStartFence) {
          if (openInlineTicks === 0) {
            openInlineTicks = run
          } else if (openInlineTicks === run) {
            openInlineTicks = 0
          }
        }
        emittedVisibleProseChars += run
        i += run
        continue
      }

      if (ch === "<" && openInlineTicks === 0) {
        const rest = chunk.slice(i, Math.min(chunk.length, i + 128))
        if (!inThinkBlock && exampleDepth === 0) {
          if (rest.startsWith("<!-->")) {
            curLineBuffer += "<!-->"
            emittedVisibleProseChars += 5
            i += 5
            continue
          }
          if (rest.startsWith("<!--->")) {
            curLineBuffer += "<!--->"
            emittedVisibleProseChars += 6
            i += 6
            continue
          }
          if (rest.startsWith("<!--")) {
            inHtmlComment = true
            curLineBuffer += "<!--"
            emittedVisibleProseChars += 4
            i += 4
            continue
          }
        }
        if (!inThinkBlock) {
          const exClose = EXAMPLE_CLOSE_AT_START_RE.exec(rest)
          if (exClose && exampleDepth > 0) {
            exampleDepth -= 1
            curLineBuffer += exClose[0]
            emittedVisibleProseChars += exClose[0].length
            i += exClose[0].length
            continue
          }
          const exOpen = EXAMPLE_OPEN_AT_START_RE.exec(rest)
          if (exOpen) {
            exampleDepth += 1
            curLineBuffer += exOpen[0]
            emittedVisibleProseChars += exOpen[0].length
            i += exOpen[0].length
            continue
          }
        }
        if (exampleDepth === 0) {
          const thOpen = THINK_OPEN_AT_START_RE.exec(rest)
          if (thOpen) {
            inThinkBlock = true
            curLineBuffer += thOpen[0]
            i += thOpen[0].length
            continue
          }
          const thClose = THINK_CLOSE_AT_START_RE.exec(rest)
          if (thClose) {
            inThinkBlock = false
            curLineBuffer += thClose[0]
            i += thClose[0].length
            continue
          }
        }
      }

      curLineBuffer += ch
      if (!inThinkBlock) {
        emittedVisibleProseChars += 1
      }
      i += 1
    }
  }

  const isAtLineStartForOrphanThink = (): boolean =>
    !isInsideProtectedContext() && openInlineTicks === 0 && /^[ ]{0,3}$/.test(curLineBuffer)

  const lineOpenFencePreview = (): boolean => {
    const trimmedIndent = curLineBuffer.replace(/^[ ]{0,3}/, "")
    return /^(?:`{3,}[^`]*|~{3,}.*)$/.test(trimmedIndent)
  }

  const shouldVetoForProseDominance = (
    localPrefixProseChars: number,
    claimedBlockChars: number
  ): boolean => {
    const totalProse = emittedVisibleProseChars + localPrefixProseChars
    const totalVisible = totalProse + claimedBlockChars
    return totalVisible > 0 && totalProse / totalVisible > QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO
  }

  const drainPendingContent = (forceFlushAll: boolean): Qwen4XmlToolCallStreamDrainResult => {
    let safeText = ""
    const extractedCalls: Array<ParsedQwen4XmlToolCall> = []

    const appendSafe = (piece: string): void => {
      if (piece.length === 0) return
      recordEmittedSafeText(piece)
      safeText += piece
    }

    while (pendingContent.length > 0) {
      if (openInlineTicks > 0 && activeXmlMode === "none") {
        const blankMatch = /\r?\n[ \t]*\r?\n/.exec(pendingContent)
        const searchEnd = blankMatch ? blankMatch.index : pendingContent.length
        let pos = 0
        let closedAt = -1
        while (pos < searchEnd) {
          if (pendingContent[pos] === "`") {
            let run = 0
            while (pos + run < pendingContent.length && pendingContent[pos + run] === "`") run += 1
            if (run === openInlineTicks) {
              closedAt = pos + run
              break
            }
            pos += run
            continue
          }
          pos += 1
        }
        if (closedAt !== -1) {
          appendSafe(pendingContent.slice(0, closedAt))
          pendingContent = pendingContent.slice(closedAt)
          continue
        }
        if (blankMatch || forceFlushAll) {
          openInlineTicks = 0
          continue
        }
        if (!pendingContent.includes("<")) {
          appendSafe(pendingContent)
          pendingContent = ""
        }
        break
      }

      if (activeXmlMode === "none") {
        let scanIdx = 0
        let foundToolStart = -1
        let foundMode: "tool_call" | "bare_function" = "tool_call"
        let incompleteBareHeaderAt = -1

        while (scanIdx < pendingContent.length) {
          const atStartOfLine =
            (scanIdx === 0 && curLineBuffer.length === 0) ||
            (scanIdx > 0 && pendingContent[scanIdx - 1] === "\n")

          if (!isInsideProtectedContext() && !lineOpenFencePreview() && atStartOfLine) {
            const fenceEnd = scanCommonMarkFenceSpanEnd(pendingContent, scanIdx)
            if (fenceEnd !== null) {
              if (fenceEnd === pendingContent.length && !forceFlushAll) {
                break
              }
              scanIdx = fenceEnd
              continue
            }
          }

          if (isInsideProtectedContext() || lineOpenFencePreview()) {
            const nlIdx = pendingContent.indexOf("\n", scanIdx)
            const gtIdx = pendingContent.indexOf(">", scanIdx)
            const stopCandidates = [nlIdx, gtIdx].filter((v) => v !== -1)
            const stepEnd =
              stopCandidates.length > 0 ? Math.min(...stopCandidates) + 1 : pendingContent.length
            appendSafe(pendingContent.slice(0, stepEnd))
            pendingContent = pendingContent.slice(stepEnd)
            scanIdx = 0
            continue
          }

          const ch = pendingContent[scanIdx]!
          if (ch === "`") {
            const inlineEnd = scanInlineCodeSpanEnd(pendingContent, scanIdx)
            if (inlineEnd !== null) {
              scanIdx = inlineEnd
              continue
            }
            if (!forceFlushAll && !/\r?\n[ \t]*\r?\n/.test(pendingContent.slice(scanIdx))) {
              if (pendingContent.indexOf("<", scanIdx) !== -1) {
                if (scanIdx > 0) {
                  appendSafe(pendingContent.slice(0, scanIdx))
                  pendingContent = pendingContent.slice(scanIdx)
                }
                scanIdx = pendingContent.length
                break
              }
            }
            let tickRun = 1
            while (
              scanIdx + tickRun < pendingContent.length &&
              pendingContent[scanIdx + tickRun] === "`"
            ) {
              tickRun += 1
            }
            scanIdx += tickRun
            continue
          }

          if (ch === "<") {
            const commentEnd = scanHtmlCommentEnd(pendingContent, scanIdx)
            if (commentEnd !== null) {
              if (commentEnd === pendingContent.length && !forceFlushAll) break
              scanIdx = commentEnd
              continue
            }
            const exampleEnd = scanExampleBlockEnd(pendingContent, scanIdx)
            if (exampleEnd !== null) {
              if (exampleEnd === pendingContent.length && !forceFlushAll) break
              scanIdx = exampleEnd
              continue
            }
            const thinkOpen = THINK_OPEN_AT_START_RE.exec(
              pendingContent.slice(scanIdx, Math.min(pendingContent.length, scanIdx + 24))
            )
            if (thinkOpen) {
              const closeRe = /<\/(?:think|thinking)\s*>/gi
              closeRe.lastIndex = scanIdx + thinkOpen[0].length
              const closeM = closeRe.exec(pendingContent)
              if (closeM) {
                scanIdx = closeM.index + closeM[0].length
                continue
              }
              if (!forceFlushAll) break
              scanIdx = pendingContent.length
              continue
            }

            if (pendingContent.startsWith(TOOL_CALL_OPEN_TAG, scanIdx)) {
              foundToolStart = scanIdx
              foundMode = "tool_call"
              break
            }
            if (pendingContent.startsWith("<function", scanIdx)) {
              const slice = pendingContent.slice(
                scanIdx,
                Math.min(pendingContent.length, scanIdx + 256)
              )
              const bareOpen = BARE_FUNCTION_OPEN_AT_START_RE.exec(slice)
              if (bareOpen) {
                const candidateName = (bareOpen[1] ?? bareOpen[2] ?? bareOpen[3] ?? "").trim()
                if (VALID_TOOL_NAME_RE.test(candidateName)) {
                  foundToolStart = scanIdx
                  foundMode = "bare_function"
                  break
                }
              } else if (
                !forceFlushAll &&
                !slice.includes(">") &&
                !slice.includes("\n") &&
                /^<function(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?)?$/i.test(slice)
              ) {
                incompleteBareHeaderAt = scanIdx
                break
              }
            }
          }

          scanIdx += 1
        }

        if (foundToolStart !== -1) {
          if (foundToolStart > 0) {
            appendSafe(pendingContent.slice(0, foundToolStart))
            pendingContent = pendingContent.slice(foundToolStart)
          }
          activeXmlMode = foundMode
          continue
        }

        if (incompleteBareHeaderAt !== -1) {
          if (incompleteBareHeaderAt > 0) {
            appendSafe(pendingContent.slice(0, incompleteBareHeaderAt))
            pendingContent = pendingContent.slice(incompleteBareHeaderAt)
          }
          break
        }

        if (forceFlushAll) {
          let finalOut = pendingContent
          pendingContent = ""
          if (!isInsideProtectedContext() && !lineOpenFencePreview()) {
            const allowStandalone = isAtLineStartForOrphanThink()
            if (TRAILING_ORPHAN_THINK_LINE_RE.test(finalOut)) {
              finalOut = stripTrailingOrphanQwen4ThinkCloseImpl(finalOut)
            } else if (allowStandalone && STANDALONE_ORPHAN_THINK_RE.test(finalOut)) {
              finalOut = ""
            }
          }
          appendSafe(finalOut)
          break
        }

        if (isInsideProtectedContext() || lineOpenFencePreview()) {
          appendSafe(pendingContent)
          pendingContent = ""
          break
        }

        const holdLen = findStreamingHoldbackSuffixLength(
          pendingContent,
          isAtLineStartForOrphanThink()
        )
        if (holdLen > 0) {
          const emitLen = pendingContent.length - holdLen
          if (emitLen > 0) {
            appendSafe(pendingContent.slice(0, emitLen))
            pendingContent = pendingContent.slice(emitLen)
          }
        } else {
          appendSafe(pendingContent)
          pendingContent = ""
        }
        break
      }

      if (activeXmlMode === "tool_call") {
        const closeIdx = findMatchingToolCallCloseIdx(pendingContent, TOOL_CALL_OPEN_TAG.length)
        if (closeIdx !== -1) {
          const blockEnd = closeIdx + TOOL_CALL_CLOSE_TAG.length
          const block = pendingContent.slice(0, blockEnd)
          pendingContent = pendingContent.slice(blockEnd)
          activeXmlMode = "none"

          if (shouldVetoForProseDominance(0, block.length)) {
            appendSafe(block)
            continue
          }
          const inner = block.slice(TOOL_CALL_OPEN_TAG.length, closeIdx)
          const parsedCalls = parseToolCallWrapperInner(
            inner,
            emittedCount + extractedCalls.length,
            toolParamTypes
          )
          if (parsedCalls !== null && parsedCalls.length > 0) {
            extractedCalls.push(...parsedCalls)
          } else {
            appendSafe(block)
          }
          continue
        }

        if (forceFlushAll) {
          const block = pendingContent
          pendingContent = ""
          activeXmlMode = "none"
          if (!shouldVetoForProseDominance(0, block.length)) {
            if (batchFallbackParser) {
              const parsed = batchFallbackParser(
                block,
                toolParamTypes,
                emittedCount + extractedCalls.length
              )
              if (parsed.toolCalls.length > 0) {
                extractedCalls.push(...parsed.toolCalls)
                if (parsed.cleanedContent.length > 0) {
                  appendSafe(parsed.cleanedContent)
                }
                continue
              }
            } else {
              const innerCalls = parseToolCallWrapperInner(
                block.slice(TOOL_CALL_OPEN_TAG.length),
                emittedCount + extractedCalls.length,
                toolParamTypes
              )
              if (innerCalls && innerCalls.length > 0) {
                extractedCalls.push(...innerCalls)
                continue
              }
            }
          }
          appendSafe(stripTrailingOrphanQwen4ThinkCloseImpl(block))
        }
        break
      }

      const bareOpen = BARE_FUNCTION_OPEN_AT_START_RE.exec(
        pendingContent.slice(0, Math.min(pendingContent.length, 256))
      )
      if (!bareOpen) {
        activeXmlMode = "none"
        continue
      }
      const matchedBare = matchBareFunctionAt(
        pendingContent,
        0,
        `call_qwen4_${emittedCount + extractedCalls.length + 1}`,
        toolParamTypes
      )
      if (matchedBare !== null) {
        const block = pendingContent.slice(0, matchedBare.endIdx)
        pendingContent = pendingContent.slice(matchedBare.endIdx)
        activeXmlMode = "none"
        if (shouldVetoForProseDominance(0, block.length)) {
          appendSafe(block)
        } else {
          extractedCalls.push(matchedBare.call)
        }
        continue
      }
      let scanAfterOpen = bareOpen[0].length
      let definiteFailureEnd = -1
      while (scanAfterOpen < pendingContent.length) {
        const nextCloseFn = pendingContent.indexOf(FUNCTION_CLOSE_TAG, scanAfterOpen)
        if (nextCloseFn === -1) break
        PARAMETER_OPEN_RE.lastIndex = scanAfterOpen
        const nextParam = PARAMETER_OPEN_RE.exec(pendingContent)
        if (nextParam !== null && nextParam.index < nextCloseFn) {
          const pClose = pendingContent.indexOf(
            PARAMETER_CLOSE_TAG,
            nextParam.index + nextParam[0].length
          )
          if (pClose === -1) break
          scanAfterOpen = pClose + PARAMETER_CLOSE_TAG.length
          continue
        }
        definiteFailureEnd = nextCloseFn + FUNCTION_CLOSE_TAG.length
        break
      }
      if (definiteFailureEnd !== -1) {
        const invalidBlock = pendingContent.slice(0, definiteFailureEnd)
        pendingContent = pendingContent.slice(definiteFailureEnd)
        activeXmlMode = "none"
        appendSafe(invalidBlock)
        continue
      }
      if (forceFlushAll) {
        const rest = pendingContent
        pendingContent = ""
        activeXmlMode = "none"
        appendSafe(stripTrailingOrphanQwen4ThinkCloseImpl(rest))
      }
      break
    }

    emittedCount += extractedCalls.length
    return { safeText, extractedCalls }
  }

  return {
    sawNativeToolCalls: () => nativeToolCallsSeen,
    emittedXmlToolCallsCount: () => emittedCount,
    hasPendingContent: () => pendingContent.length > 0,
    isInXmlToolCall: () => activeXmlMode !== "none",
    observePassthrough: (text: string) => {
      if (!nativeToolCallsSeen && text.length > 0) {
        recordEmittedSafeText(text)
      }
    },
    markNativeToolCalls: () => {
      nativeToolCallsSeen = true
      if (pendingContent.length === 0) return ""
      const text = pendingContent
      pendingContent = ""
      activeXmlMode = "none"
      return text
    },
    push: (contentDelta: string, forceFlushAll = false) => {
      if (nativeToolCallsSeen) {
        return { safeText: contentDelta, extractedCalls: [] }
      }
      if (
        !forceFlushAll &&
        pendingContent.length === 0 &&
        activeXmlMode === "none" &&
        openInlineTicks === 0 &&
        !contentDelta.includes("<")
      ) {
        recordEmittedSafeText(contentDelta)
        return { safeText: contentDelta, extractedCalls: [] }
      }
      if (contentDelta.length > 0) {
        pendingContent += contentDelta
      }
      return drainPendingContent(forceFlushAll)
    },
    flush: () => {
      if (nativeToolCallsSeen || pendingContent.length === 0) {
        return { safeText: "", extractedCalls: [] }
      }
      return drainPendingContent(true)
    }
  }
}
