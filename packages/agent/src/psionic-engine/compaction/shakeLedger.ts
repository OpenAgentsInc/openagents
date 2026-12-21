import fs from "node:fs"
import {
  TOOL_REJECTION_OR_PERMISSION_DENIAL_RE,
  isDeniedOrErroredReadResult
} from "./boundaries.ts"
import {
  classifyEpistemicStance,
  extractReadLineRange,
  extractSpillLogReferences,
  extractSubstantiveUserPromptText,
  groupAtomicMessages,
  isSyntheticMidTurnUserMessage,
  looksLikeToolFailure,
  pickStringArg,
  safeParseJsonObject,
  sanitizeToolOutputForCompaction,
  stripLeadingEpistemicTag,
  stripReasoningFromMessage,
  summarizeBashResultOneLine,
  tagEpistemicClaim,
  truncateHeadTail
} from "./sharedHelpers.ts"
import {
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  MICROCOMPACT_OPEN_TAG,
  MID_TURN_LEDGER_CLOSE_TAG,
  MID_TURN_LEDGER_MAX_CHARS,
  MID_TURN_LEDGER_OPEN_TAG,
  type CompactionMessageLike,
  type CompactionRuntimeBindings
} from "./types.ts"
export const SHAKE_STUB_MIN_TOOL_CHARS = 320
export function formatTranscriptRecoveryFooter(input: {
  readonly transcriptPath?: string | undefined
  readonly startLine?: number | undefined
  readonly endLine?: number | undefined
  readonly messageCount?: number | undefined
}): string {
  const rawPath = input.transcriptPath?.trim()
  if (!rawPath) return ""
  const startLine = Math.max(1, Math.floor(input.startLine ?? 1))
  let endLine =
    input.endLine !== undefined && Number.isFinite(input.endLine) && input.endLine >= startLine
      ? Math.floor(input.endLine)
      : undefined
  if (endLine === undefined) {
    try {
      const stat = fs.statSync(rawPath)
      if (stat.isFile() && stat.size > 0 && stat.size <= 8 * 1024 * 1024) {
        const lines = fs
          .readFileSync(rawPath, "utf8")
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0).length
        if (lines >= startLine) endLine = lines
      }
    } catch {}
  }
  const resolvedEnd = Math.max(startLine, endLine ?? Math.max(startLine, input.messageCount ?? 1))
  return `Transcript recovery: ${rawPath} (JSONL lines ${startLine}-${resolvedEnd}) — read/grep this range if exact pre-compaction details are needed.`
}
function mergePriorMidTurnLedger(
  content: string,
  filesRead: Map<string, Set<string>>,
  filesEdited: Map<string, number>,
  spillRefs: Set<string>,
  commandsRun: Array<string>,
  priorUserTurns: Array<string>
): void {
  const start = content.indexOf(MID_TURN_LEDGER_OPEN_TAG)
  const end = content.indexOf(MID_TURN_LEDGER_CLOSE_TAG)
  if (start < 0 || end <= start) return
  const body = content.slice(start + MID_TURN_LEDGER_OPEN_TAG.length, end)
  for (const ref of extractSpillLogReferences(body)) spillRefs.add(ref)
  let section: "none" | "prior_users" | "read" | "edited" | "commands" | "spills" = "none"
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith("Prior user turns:")) {
      section = "prior_users"
      continue
    }
    if (line.startsWith("Files read:")) {
      section = "read"
      continue
    }
    if (line.startsWith("Files edited/written:")) {
      section = "edited"
      continue
    }
    if (line.startsWith("Commands run")) {
      section = "commands"
      continue
    }
    if (line.startsWith("Spilled output logs:")) {
      section = "spills"
      continue
    }
    if (
      line.startsWith("Searches:") ||
      line.startsWith("Key notes:") ||
      line.startsWith("Open errors:")
    ) {
      section = "none"
      continue
    }
    if (!line.startsWith("- ")) continue
    const item = line.slice(2).trim()
    if (section === "prior_users") {
      if (item.length > 0 && priorUserTurns[priorUserTurns.length - 1] !== item)
        priorUserTurns.push(item)
    } else if (section === "read") {
      const m = item.match(/^(.+?)\s+\(lines?\s+([^)]+)\)$/)
      if (m?.[1] && m[2]) {
        const set = filesRead.get(m[1]) ?? new Set<string>()
        for (const r of m[2]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean))
          set.add(r)
        filesRead.set(m[1], set)
      } else if (item.length > 0) {
        filesRead.set(item, filesRead.get(item) ?? new Set<string>())
      }
    } else if (section === "edited") {
      const m = item.match(/^(.+?)\s+\((\d+)\s+(?:edits?|writes?|changes?)\)$/)
      if (m?.[1] && m[2]) {
        const count = Number.parseInt(m[2], 10)
        filesEdited.set(
          m[1],
          Math.max(filesEdited.get(m[1]) ?? 0, Number.isFinite(count) ? count : 1)
        )
      } else if (item.length > 0) {
        filesEdited.set(item, Math.max(filesEdited.get(item) ?? 0, 1))
      }
    } else if (section === "commands") {
      commandsRun.push(stripLeadingEpistemicTag(item))
    } else if (
      section === "spills" &&
      item.startsWith("/") &&
      (item.endsWith(".txt") || item.endsWith(".log"))
    ) {
      spillRefs.add(item)
    }
  }
}
export interface FoldedActionLedger {
  readonly ledgerText: string
  readonly archivedRounds: number
  readonly archivedToolOutputs: number
  readonly filesReadList: ReadonlyArray<string>
  readonly filesEditedList: ReadonlyArray<string>
  readonly commandsRun: ReadonlyArray<string>
  readonly openErrors: ReadonlyArray<string>
  readonly spillLogRefsList: ReadonlyArray<string>
}
export function foldMiddleMessagesIntoLedger(
  middleMessages: ReadonlyArray<CompactionMessageLike>,
  opts: {
    readonly editCountsByFile?: Readonly<Record<string, number>> | undefined
    readonly activeWorktree?: string | undefined
    readonly headerKeptLabel: string
    readonly verboseCommandsHeader: boolean
    readonly trackOpenErrors: boolean
    readonly bindings?: CompactionRuntimeBindings | undefined
  }
): FoldedActionLedger {
  const filesRead = new Map<string, Set<string>>()
  const filesEdited = new Map<string, number>()
  const spillRefs = new Set<string>()
  const commandsRun: Array<string> = []
  const openErrors: Array<string> = []
  const priorUserTurns: Array<string> = []
  const searches: Array<string> = []
  const proseNotes: Array<string> = []
  let archivedToolOutputs = 0
  let archivedRounds = 0
  const formatVisual = (opts.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS).formatVisualToolAction
  for (const msg of middleMessages) {
    if (msg.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
      mergePriorMidTurnLedger(
        msg.content,
        filesRead,
        filesEdited,
        spillRefs,
        commandsRun,
        priorUserTurns
      )
    }
    for (const ref of extractSpillLogReferences(msg.content)) spillRefs.add(ref)
  }
  for (const group of groupAtomicMessages(middleMessages)) {
    const head = group[0]
    if (!head) continue
    if (head.role === "assistant" && head.toolCalls && head.toolCalls.length > 0) {
      archivedRounds += 1
      const toolResultsById = new Map<string, CompactionMessageLike>()
      for (const m of group.slice(1)) {
        if (m.role === "tool") {
          archivedToolOutputs += 1
          if (m.toolCallId) toolResultsById.set(m.toolCallId, m)
        }
      }
      for (const call of head.toolCalls) {
        const parsedArgs = safeParseJsonObject(call.arguments)
        const rawToolOut = toolResultsById.get(call.id)?.content ?? ""
        const toolOut = sanitizeToolOutputForCompaction(rawToolOut)
        const visualAction = formatVisual?.(call.name, pickStringArg(parsedArgs, "kind"))
        if (call.name === "read") {
          const target = pickStringArg(parsedArgs, "filePath", "path", "file_path") || "(unknown)"
          if (!isDeniedOrErroredReadResult(rawToolOut)) {
            const ranges = filesRead.get(target) ?? new Set<string>()
            ranges.add(extractReadLineRange(parsedArgs, toolOut))
            filesRead.set(target, ranges)
          } else if (
            opts.trackOpenErrors &&
            !TOOL_REJECTION_OR_PERMISSION_DENIAL_RE.test(rawToolOut.trim())
          ) {
            openErrors.push(
              `read(${target}): ${toolOut.split(/\r?\n/)[0]?.slice(0, 96) ?? "failed"}`
            )
          }
        } else if (call.name === "read_image") {
          if (!isDeniedOrErroredReadResult(rawToolOut)) {
            const target = pickStringArg(parsedArgs, "path", "filePath", "file_path") || "(image)"
            const ranges = filesRead.get(target) ?? new Set<string>()
            ranges.add("image")
            filesRead.set(target, ranges)
          }
        } else if (visualAction !== undefined) {
          const firstOut =
            toolOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? ""
          commandsRun.push(
            firstOut.length > 0
              ? `\`${visualAction}\` -> ${firstOut.slice(0, 96)}`
              : `\`${visualAction}\``
          )
        } else if (call.name === "write" || call.name === "edit") {
          const target = pickStringArg(parsedArgs, "filePath", "path", "file_path")
          if (
            target &&
            !looksLikeToolFailure(rawToolOut) &&
            !isDeniedOrErroredReadResult(rawToolOut)
          ) {
            filesEdited.set(target, (filesEdited.get(target) ?? 0) + 1)
          } else if (opts.trackOpenErrors && target && looksLikeToolFailure(rawToolOut)) {
            openErrors.push(
              `${call.name}(${target}): ${toolOut.split(/\r?\n/)[0]?.slice(0, 96) ?? "failed"}`
            )
          }
        } else if (call.name === "bash") {
          const cmd = pickStringArg(parsedArgs, "command").replace(/\s+/g, " ").slice(0, 72)
          const { exitTag, oneLine } = summarizeBashResultOneLine(toolOut)
          const entry =
            oneLine.length > 0 ? `\`${cmd}\` -> ${exitTag}: ${oneLine}` : `\`${cmd}\` -> ${exitTag}`
          commandsRun.push(entry)
          if (opts.trackOpenErrors) {
            if (exitTag === "exit 0" || exitTag === "done") {
              if (/\b(?:test|check|verify|tsc|vitest|pytest|cargo|build)\b/i.test(cmd))
                openErrors.length = 0
            } else {
              openErrors.push(entry)
            }
          }
        } else if (call.name === "grep" || call.name === "glob" || call.name === "list") {
          const query = pickStringArg(parsedArgs, "pattern", "query", "path") || "."
          const firstOutLine =
            toolOut
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? ""
          const matchCount = toolOut.length > 0 ? toolOut.split(/\r?\n/).filter(Boolean).length : 0
          searches.push(
            firstOutLine.startsWith("No ") || firstOutLine.startsWith("(empty")
              ? `${call.name}(${query.slice(0, 48)}) -> 0`
              : `${call.name}(${query.slice(0, 48)}) -> ${matchCount} lines`
          )
        }
      }
      if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
        const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 140)
        proseNotes.push(
          tagEpistemicClaim(rawNote, classifyEpistemicStance(rawNote, { backedByToolOutput: true }))
        )
      }
    } else if (head.role === "assistant") {
      if (head.content.trim().length >= 40 && !head.content.includes(MID_TURN_LEDGER_OPEN_TAG)) {
        const rawNote = head.content.replace(/\s+/g, " ").trim().slice(0, 160)
        proseNotes.push(
          tagEpistemicClaim(
            rawNote,
            classifyEpistemicStance(rawNote, { backedByToolOutput: false })
          )
        )
      }
    } else if (head.role === "user") {
      if (!isSyntheticMidTurnUserMessage(head)) {
        const summary = extractSubstantiveUserPromptText(head.content)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180)
        if (summary.length > 0 && priorUserTurns[priorUserTurns.length - 1] !== summary)
          priorUserTurns.push(summary)
      }
    } else if (head.role === "tool") {
      archivedToolOutputs += 1
    }
  }
  if (opts.editCountsByFile) {
    for (const [filePath, count] of Object.entries(opts.editCountsByFile)) {
      if (filePath.trim().length > 0 && count > 0) {
        filesEdited.set(filePath, Math.max(filesEdited.get(filePath) ?? 0, count))
      }
    }
  }
  const filesReadList: Array<string> = []
  for (const [filePath, ranges] of filesRead.entries()) {
    const rangeList = [...ranges].slice(0, 6).join(", ")
    filesReadList.push(rangeList.length > 0 ? `${filePath} (lines ${rangeList})` : filePath)
  }
  const filesEditedList: Array<string> = []
  for (const [filePath, count] of filesEdited.entries()) {
    filesEditedList.push(`${filePath} (${count} ${count === 1 ? "edit" : "edits"})`)
  }
  const spillLogRefsList = [...spillRefs]
  const ledgerLines: Array<string> = [
    MID_TURN_LEDGER_OPEN_TAG,
    `Archived ${archivedRounds} earlier tool round${archivedRounds === 1 ? "" : "s"} (${archivedToolOutputs} tool output${archivedToolOutputs === 1 ? "" : "s"}); pinned system prompt, active user prompt, and ${opts.headerKeptLabel}`
  ]
  if (opts.activeWorktree && opts.activeWorktree.trim().length > 0) {
    ledgerLines.push(`Active worktree: ${opts.activeWorktree.trim()}`)
  }
  if (priorUserTurns.length > 0)
    ledgerLines.push("Prior user turns:", ...priorUserTurns.slice(-8).map((i) => `- ${i}`))
  if (filesEditedList.length > 0)
    ledgerLines.push("Files edited/written:", ...filesEditedList.slice(0, 24).map((i) => `- ${i}`))
  if (filesReadList.length > 0)
    ledgerLines.push("Files read:", ...filesReadList.slice(0, 24).map((i) => `- ${i}`))
  if (commandsRun.length > 0) {
    ledgerLines.push(
      opts.verboseCommandsHeader
        ? "Commands run (already executed in this workspace — use recorded results instead of re-running identical commands):"
        : "Commands run:",
      ...commandsRun.slice(-16).map((i) => `- [VERIFIED] ${stripLeadingEpistemicTag(i)}`)
    )
  }
  if (opts.trackOpenErrors && openErrors.length > 0)
    ledgerLines.push("Open errors:", ...openErrors.slice(-6).map((e) => `- ${e}`))
  if (spillLogRefsList.length > 0)
    ledgerLines.push("Spilled output logs:", ...spillLogRefsList.slice(-12).map((r) => `- ${r}`))
  if (searches.length > 0) ledgerLines.push(`Searches: ${searches.slice(-8).join("; ")}`)
  if (proseNotes.length > 0)
    ledgerLines.push("Key notes:", ...proseNotes.slice(-4).map((n) => `- ${n}`))
  ledgerLines.push(MID_TURN_LEDGER_CLOSE_TAG)
  let ledgerText = ledgerLines.join("\n")
  if (ledgerText.length > MID_TURN_LEDGER_MAX_CHARS) {
    const inner = ledgerText.slice(
      MID_TURN_LEDGER_OPEN_TAG.length,
      ledgerText.length - MID_TURN_LEDGER_CLOSE_TAG.length
    )
    const clippedInner = truncateHeadTail(
      inner,
      MID_TURN_LEDGER_MAX_CHARS -
        MID_TURN_LEDGER_OPEN_TAG.length -
        MID_TURN_LEDGER_CLOSE_TAG.length -
        4
    )
    ledgerText = `${MID_TURN_LEDGER_OPEN_TAG}\n${clippedInner.trim()}\n${MID_TURN_LEDGER_CLOSE_TAG}`
  }
  return {
    ledgerText,
    archivedRounds,
    archivedToolOutputs,
    filesReadList,
    filesEditedList,
    commandsRun,
    openErrors,
    spillLogRefsList
  }
}
export function hasTrimmableHistoricalToolOutputs(
  messages: ReadonlyArray<CompactionMessageLike>
): boolean {
  const nonSystem =
    messages.length > 0 && messages[0]?.role === "system" ? messages.slice(1) : messages
  const groups = groupAtomicMessages(nonSystem)
  if (groups.length <= 1) return false
  let historicalToolChars = 0
  for (let i = 0; i < groups.length - 1; i += 1) {
    for (const msg of groups[i]!) {
      if (msg.role !== "tool") continue
      const trimmed = msg.content.trim()
      if (trimmed.startsWith(MICROCOMPACT_OPEN_TAG) || trimmed.startsWith("[shaken tool output:"))
        continue
      if (trimmed.length > SHAKE_STUB_MIN_TOOL_CHARS) return true
      historicalToolChars += trimmed.length
      if (historicalToolChars >= 800) return true
    }
  }
  return false
}
function splitToolPreservedXmlTail(content: string): {
  readonly baseContent: string
  readonly preservedSuffix: string
} {
  let cutIdx = content.length
  for (const marker of [
    "\n\n<nested_workspace_instructions ",
    "\n\n<nested_gotchas ",
    "\n\n<skill name="
  ]) {
    const idx = content.indexOf(marker)
    if (idx >= 0 && idx < cutIdx) cutIdx = idx
  }
  return cutIdx >= content.length
    ? { baseContent: content, preservedSuffix: "" }
    : { baseContent: content.slice(0, cutIdx), preservedSuffix: content.slice(cutIdx) }
}
export function formatShakenToolStub(
  call: { readonly name: string; readonly arguments: string } | undefined,
  toolMsg: CompactionMessageLike
): string {
  const { baseContent, preservedSuffix } = splitToolPreservedXmlTail(toolMsg.content)
  const trimmed = baseContent.trim()
  if (
    trimmed.length <= SHAKE_STUB_MIN_TOOL_CHARS ||
    trimmed.startsWith(MICROCOMPACT_OPEN_TAG) ||
    trimmed.startsWith("[shaken tool output:")
  ) {
    return toolMsg.content
  }
  const toolName = toolMsg.toolName ?? call?.name ?? "tool"
  const parsedArgs = call ? safeParseJsonObject(call.arguments) : {}
  const target = pickStringArg(
    parsedArgs,
    "filePath",
    "path",
    "file_path",
    "command",
    "pattern",
    "query"
  )
    .replace(/\s+/g, " ")
    .slice(0, 72)
  const spillRefs = extractSpillLogReferences(baseContent)
  const spillTag = spillRefs[0] ? ` · full: ${spillRefs[0]}` : ""
  let statusAndDetail: string
  if (toolName === "bash") {
    const { exitTag, oneLine } = summarizeBashResultOneLine(baseContent)
    statusAndDetail = oneLine.length > 0 ? `${exitTag} · ${oneLine}` : exitTag
  } else if (looksLikeToolFailure(baseContent)) {
    const errLine =
      baseContent
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? "error"
    statusAndDetail = `error · ${errLine.slice(0, 96)}`
  } else {
    const lineCount = baseContent.split(/\r?\n/).length
    const range = toolName === "read" ? extractReadLineRange(parsedArgs, baseContent) : ""
    statusAndDetail = range && range !== "full" ? `ok · lines ${range}` : `ok · ${lineCount} lines`
  }
  const stub = `[shaken tool output: ${toolName}${target.length > 0 ? ` ${target}` : ""} · ${statusAndDetail}${spillTag}]`
  return preservedSuffix.length > 0 ? `${stub}${preservedSuffix}` : stub
}
export function stubAtomicGroupTools<TMessage extends CompactionMessageLike>(
  group: ReadonlyArray<TMessage>
): { readonly messages: ReadonlyArray<TMessage>; readonly stubbedCount: number } {
  const head = group[0]
  if (!head || head.role !== "assistant" || !head.toolCalls || head.toolCalls.length === 0) {
    return { messages: group, stubbedCount: 0 }
  }
  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const tc of head.toolCalls) callById.set(tc.id, tc)
  let stubbedCount = 0
  const next: Array<TMessage> = [stripReasoningFromMessage(head)]
  for (const m of group.slice(1)) {
    if (m.role !== "tool") {
      next.push(m)
      continue
    }
    const call = m.toolCallId ? callById.get(m.toolCallId) : undefined
    const stubbed = formatShakenToolStub(call, m)
    if (stubbed.length < m.content.length) {
      stubbedCount += 1
      next.push({ ...m, content: stubbed } as TMessage)
    } else {
      next.push(m)
    }
  }
  return { messages: next, stubbedCount }
}
