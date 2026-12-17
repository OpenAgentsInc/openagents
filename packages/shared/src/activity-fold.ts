import type {
  ActivityItem,
  ChatMessage,
  ToolCallEntry,
  WorkerFileDiff
} from "./wire.ts"

const durationBetween = (
  startedAtMs: number | undefined,
  endedAtMs: number | undefined
): number | undefined => {
  if (
    startedAtMs === undefined ||
    endedAtMs === undefined ||
    startedAtMs <= 0 ||
    endedAtMs < startedAtMs
  ) {
    return undefined
  }
  return endedAtMs - startedAtMs
}

const nextActivityId = (msg: ChatMessage, prefix: string): string =>
  `${msg.id}-${prefix}-${(msg.activity?.length ?? 0) + 1}`

/**
 * Closes any currently streaming `thought` row at the tail of `activity` so the
 * next thought burst opens a distinct row below intervening tools or prose
 * (matches Desktop `thought_open = false` on any non-thought worker line).
 */
export const closeStreamingThoughts = (
  items: ReadonlyArray<ActivityItem>,
  nowMs?: number
): Array<ActivityItem> => {
  let changed = false
  const out = items.map((item) => {
    if (item.kind === "thought" && item.running === true) {
      changed = true
      const durationMs = durationBetween(item.startedAtMs, nowMs)
      return {
        ...item,
        running: false,
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    }
    return item
  })
  return changed ? out : [...items]
}

/**
 * Mirrors Desktop `cp_reply_to_said`: when the agent streams interim prose into
 * `msg.text` before calling tools or starting another reasoning step, move that
 * trimmed prose into the chronological `activity` timeline right before the new
 * step so subsequent thoughts and tools render below it.
 */
const promoteInterimReply = (
  msg: ChatMessage,
  items: Array<ActivityItem>
): { readonly items: Array<ActivityItem>; readonly text: string } => {
  if (msg.text.length === 0) return { items, text: msg.text }
  const trimmed = msg.text.trim()
  if (trimmed.length === 0) return { items, text: "" }
  items.push({
    id: `${msg.id}-said-${items.length + 1}`,
    kind: "said",
    text: trimmed,
    running: false
  })
  return { items, text: "" }
}

/**
 * Appends a streamed reasoning delta into the active assistant message.
 * Coalesces consecutive thought chunks into the open tail thought row; opens a
 * fresh thought row whenever a tool call or interim prose separated them.
 */
export const applyThoughtToMessage = (
  msg: ChatMessage,
  delta: string,
  nowMs?: number
): ChatMessage => {
  if (delta.length === 0) return msg
  const baseItems = [...(msg.activity ?? [])]
  const promoted = promoteInterimReply(msg, baseItems)
  const items = promoted.items
  const tail = items[items.length - 1]
  if (tail && tail.kind === "thought" && tail.running === true) {
    items[items.length - 1] = {
      ...tail,
      text: `${tail.text ?? ""}${delta}`
    }
  } else {
    items.push({
      id: `${msg.id}-thought-${items.length + 1}`,
      kind: "thought",
      text: delta,
      running: true,
      ...(nowMs !== undefined && nowMs > 0 ? { startedAtMs: nowMs } : {})
    })
  }
  return {
    ...msg,
    thinking: msg.thinking + delta,
    text: promoted.text,
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Appends streamed assistant reply text. Closes any open thought row so later
 * thoughts after an intervening tool call stay properly segmented.
 */
export const applyReplyToMessage = (
  msg: ChatMessage,
  delta: string,
  nowMs?: number
): ChatMessage => {
  if (delta.length === 0) return msg
  const items = closeStreamingThoughts(msg.activity ?? [], nowMs)
  return {
    ...msg,
    text: msg.text + delta,
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Records an in-flight command/tool invocation (`MWW_ASK` / `tool_progress` /
 * `tool_call`) so it renders immediately in the chronological tree with a live
 * spinner until its matching `command` / `tool_result` arrives.
 */
export const applyRunningToolToMessage = (
  msg: ChatMessage,
  opts: {
    readonly id?: string | undefined
    readonly kind: "command" | "view"
    readonly command?: string | undefined
    readonly path?: string | undefined
    readonly nowMs?: number | undefined
  }
): ChatMessage => {
  const closed = closeStreamingThoughts(msg.activity ?? [], opts.nowMs)
  const promoted = promoteInterimReply(msg, closed)
  const items = promoted.items
  const id = opts.id && opts.id.length > 0 ? opts.id : nextActivityId({ ...msg, activity: items }, opts.kind)
  const item: ActivityItem = opts.kind === "view"
    ? {
      id,
      kind: "view",
      path: opts.path ?? "",
      found: true,
      output: "",
      running: true,
      ...(opts.nowMs !== undefined && opts.nowMs > 0 ? { startedAtMs: opts.nowMs } : {})
    }
    : {
      id,
      kind: "command",
      command: opts.command ?? "",
      exit: null,
      timedOut: false,
      output: "",
      running: true,
      ...(opts.nowMs !== undefined && opts.nowMs > 0 ? { startedAtMs: opts.nowMs } : {})
    }
  items.push(item)
  return {
    ...msg,
    text: promoted.text,
    activity: items,
    ...(msg.startedAtMs === undefined && opts.nowMs !== undefined && opts.nowMs > 0
      ? { startedAtMs: opts.nowMs }
      : {})
  }
}

/**
 * Settles a completed command (`MWW_COMMAND` / `tool_result`) in-place onto the
 * first matching running row (matching Desktop `cp_call_done`), or appends a
 * new completed row if none was in flight. Also appends to `msg.tools`.
 */
export const applyCommandResultToMessage = (
  msg: ChatMessage,
  entry: ToolCallEntry,
  nowMs?: number
): ChatMessage => {
  const closed = closeStreamingThoughts(msg.activity ?? [], nowMs)
  const promoted = promoteInterimReply(msg, closed)
  const items = promoted.items

  const matchIdx = items.findIndex(
    (it) =>
      it.running === true &&
      it.kind === "command" &&
      ((entry.id.length > 0 && it.id === entry.id) ||
        (it.command ?? "") === entry.command)
  )

  if (matchIdx >= 0) {
    const prev = items[matchIdx]!
    const durationMs = durationBetween(prev.startedAtMs, nowMs)
    items[matchIdx] = {
      ...prev,
      id: entry.id || prev.id,
      command: entry.command,
      exit: entry.exit,
      timedOut: entry.timedOut,
      output: entry.output,
      running: false,
      ...(durationMs !== undefined ? { durationMs } : {})
    }
  } else {
    items.push({
      id: entry.id || nextActivityId({ ...msg, activity: items }, "cmd"),
      kind: "command",
      command: entry.command,
      exit: entry.exit,
      timedOut: entry.timedOut,
      output: entry.output,
      running: false
    })
  }

  return {
    ...msg,
    text: promoted.text,
    tools: [...msg.tools, entry],
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Records a completed file read (`MWW_VIEW` / `Read` tool result) in both the
 * chronological `activity` timeline and `msg.tools`.
 */
export const applyViewResultToMessage = (
  msg: ChatMessage,
  entry: ToolCallEntry,
  nowMs?: number
): ChatMessage => {
  const closed = closeStreamingThoughts(msg.activity ?? [], nowMs)
  const promoted = promoteInterimReply(msg, closed)
  const items = promoted.items

  const matchIdx = items.findIndex(
    (it) =>
      it.running === true &&
      it.kind === "view" &&
      ((entry.id.length > 0 && it.id === entry.id) ||
        (it.path ?? "") === entry.path)
  )

  const output = entry.output.length > 0 ? entry.output : entry.found ? "" : "No such file."

  if (matchIdx >= 0) {
    const prev = items[matchIdx]!
    const durationMs = durationBetween(prev.startedAtMs, nowMs)
    items[matchIdx] = {
      ...prev,
      id: entry.id || prev.id,
      path: entry.path,
      found: entry.found,
      output,
      running: false,
      ...(durationMs !== undefined ? { durationMs } : {})
    }
  } else {
    items.push({
      id: entry.id || nextActivityId({ ...msg, activity: items }, "view"),
      kind: "view",
      path: entry.path,
      found: entry.found,
      output,
      running: false
    })
  }

  return {
    ...msg,
    text: promoted.text,
    tools: [...msg.tools, entry],
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Upserts a structured subagent lifecycle/progress entry (`kind: "subagent"`)
 * in the assistant message's chronological `activity` timeline.
 */
export const applySubagentToMessage = (
  msg: ChatMessage,
  subagent: {
    readonly subagentId: string
    readonly agent: string
    readonly description: string
    readonly status: "running" | "completed" | "failed" | "stopped"
    readonly directory?: string | undefined
    readonly toolCount?: number | undefined
    readonly currentAction?: string | undefined
    readonly waitingPermission?: boolean | undefined
    readonly output?: string | undefined
    readonly errorText?: string | undefined
    readonly startedAtMs?: number | undefined
    readonly durationMs?: number | undefined
  },
  nowMs?: number
): ChatMessage => {
  const closed = closeStreamingThoughts(msg.activity ?? [], nowMs)
  const promoted = promoteInterimReply(msg, closed)
  const items = promoted.items
  const running = subagent.status === "running"
  const idx = items.findIndex(
    (it) => it.kind === "subagent" && it.subagentId === subagent.subagentId
  )
  const existing = idx >= 0 ? items[idx] : undefined
  const startedAtMs = subagent.startedAtMs ?? existing?.startedAtMs ?? nowMs
  const durationMs =
    subagent.durationMs ?? (!running ? durationBetween(startedAtMs, nowMs) : existing?.durationMs)
  const outputText =
    subagent.output ??
    subagent.errorText ??
    existing?.output

  const nextItem: ActivityItem = {
    id: existing?.id ?? `${msg.id}-subagent-${subagent.subagentId}`,
    kind: "subagent",
    subagentId: subagent.subagentId,
    agent: subagent.agent || existing?.agent || "general",
    description: subagent.description || existing?.description || "",
    status: subagent.status,
    running,
    ...(subagent.directory ?? existing?.directory
      ? { directory: subagent.directory ?? existing?.directory }
      : {}),
    ...(subagent.toolCount !== undefined
      ? { toolCount: subagent.toolCount }
      : existing?.toolCount !== undefined
        ? { toolCount: existing.toolCount }
        : {}),
    ...(subagent.currentAction !== undefined
      ? { currentAction: subagent.currentAction }
      : !running
        ? {}
        : existing?.currentAction !== undefined
          ? { currentAction: existing.currentAction }
          : {}),
    ...(subagent.waitingPermission !== undefined
      ? { waitingPermission: subagent.waitingPermission }
      : {}),
    ...(outputText !== undefined ? { output: outputText } : {}),
    ...(startedAtMs !== undefined && startedAtMs > 0 ? { startedAtMs } : {}),
    ...(durationMs !== undefined ? { durationMs } : {})
  }

  if (idx >= 0) {
    items[idx] = nextItem
  } else {
    items.push(nextItem)
  }

  return {
    ...msg,
    text: promoted.text,
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Attaches structured file diff metadata (`+added/-removed` + unified patch)
 * to the latest matching edit/write command row in `msg.activity` (or appends one).
 */
export const applyDiffToMessage = (
  msg: ChatMessage,
  diff: WorkerFileDiff,
  nowMs?: number
): ChatMessage => {
  const closed = closeStreamingThoughts(msg.activity ?? [], nowMs)
  const promoted = promoteInterimReply(msg, closed)
  const items = promoted.items
  let matched = false
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i]!
    if (
      it.kind === "command" &&
      (it.path === diff.filePath || (it.command ?? "").includes(diff.filePath))
    ) {
      items[i] = {
        ...it,
        path: diff.filePath,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        ...(diff.patch !== undefined ? { patch: diff.patch } : {})
      }
      matched = true
      break
    }
  }
  if (!matched) {
    items.push({
      id: nextActivityId({ ...msg, activity: items }, "diff"),
      kind: "command",
      command: diff.summary,
      path: diff.filePath,
      exit: 0,
      timedOut: false,
      output: diff.patch ?? diff.summary,
      running: false,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      ...(diff.patch !== undefined ? { patch: diff.patch } : {})
    })
  }
  return {
    ...msg,
    text: promoted.text,
    activity: items,
    ...(msg.startedAtMs === undefined && nowMs !== undefined && nowMs > 0
      ? { startedAtMs: nowMs }
      : {})
  }
}

/**
 * Marks any in-flight tool rows as interrupted when a turn automatically resumes
 * on a fresh sandbox container, keeping the assistant message streaming so the
 * continuation appends cleanly into the same activity timeline.
 */
export const markInFlightToolsInterruptedForResume = (
  msg: ChatMessage,
  nowMs?: number
): ChatMessage => {
  const rawItems = msg.activity
  if (rawItems === undefined || rawItems.length === 0) return msg
  let changed = false
  const nextItems = rawItems.map((it) => {
    if (it.running !== true) return it
    changed = true
    const durationMs = durationBetween(it.startedAtMs, nowMs)
    const isUnfinishedTool =
      (it.kind === "command" && (it.exit === null || it.exit === undefined)) ||
      it.kind === "view"
    return {
      ...it,
      running: false,
      ...(isUnfinishedTool ? { interrupted: true } : {}),
      ...(durationMs !== undefined ? { durationMs } : {})
    }
  })
  return changed ? { ...msg, activity: nextItems } : msg
}

/**
 * Marks all remaining in-flight activity rows settled when a turn finishes,
 * stops, errors, or is split by a mid-turn steer.
 */
export const settleMessageActivity = (
  msg: ChatMessage,
  opts?: {
    readonly ending?: string | null | undefined
    readonly finalText?: string | undefined
    readonly nowMs?: number | undefined
    readonly markUnfinishedInterrupted?: boolean | undefined
  }
): ChatMessage => {
  const rawItems = msg.activity
  const markInterrupted =
    opts?.markUnfinishedInterrupted ??
    (opts?.ending === "interrupted" || opts?.ending === "failed")
  let settledItems: Array<ActivityItem> | undefined = undefined
  if (rawItems !== undefined) {
    settledItems = rawItems.map((it) => {
      if (it.running !== true) return it
      const durationMs = durationBetween(it.startedAtMs, opts?.nowMs)
      const isUnfinishedTool =
        markInterrupted &&
        ((it.kind === "command" && (it.exit === null || it.exit === undefined)) ||
          it.kind === "view")
      return {
        ...it,
        running: false,
        ...(isUnfinishedTool ? { interrupted: true } : {}),
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    })
  }

  const totalDuration =
    msg.durationMs ?? durationBetween(msg.startedAtMs, opts?.nowMs)

  const nextText =
    msg.text.length > 0
      ? msg.text
      : opts?.finalText !== undefined && opts.finalText.length > 0
        ? opts.finalText
        : msg.text

  return {
    ...msg,
    text: nextText,
    ending: opts?.ending !== undefined ? opts.ending : msg.ending,
    streaming: false,
    ...(settledItems !== undefined ? { activity: settledItems } : {}),
    ...(totalDuration !== undefined ? { durationMs: totalDuration } : {})
  }
}

/**
 * Returns the chronological activity timeline for rendering. When a message
 * originates from an older snapshot or test fixture without `msg.activity`,
 * synthesizes fallback items from `msg.thinking` and `msg.tools`.
 */
export const resolveMessageActivity = (msg: ChatMessage): ReadonlyArray<ActivityItem> => {
  if (msg.activity !== undefined) return msg.activity
  const out: Array<ActivityItem> = []
  if (msg.thinking.length > 0) {
    out.push({
      id: `${msg.id}-thought-1`,
      kind: "thought",
      text: msg.thinking,
      running: msg.streaming && msg.text.length === 0 && msg.tools.length === 0
    })
  }
  for (const tool of msg.tools) {
    out.push(
      tool.kind === "view"
        ? {
          id: tool.id,
          kind: "view",
          path: tool.path,
          found: tool.found,
          output: tool.output,
          running: false
        }
        : {
          id: tool.id,
          kind: "command",
          command: tool.command,
          exit: tool.exit,
          timedOut: tool.timedOut,
          output: tool.output,
          running: false
        }
    )
  }
  return out
}

/**
 * Normalizes a persisted cloud tool event (`toolName` + `toolArgs`) into the
 * Desktop command/view representation (e.g. preserving `Edit path`, `Grep pat`,
 * `Glob pat`, `Read path`).
 */
export const normalizeCloudToolCommand = (toolName: string, toolArgs: string): string => {
  const name = toolName.trim()
  const args = toolArgs.trim()
  if (name.length === 0) return args
  const lower = name.toLowerCase()
  if (lower === "bash" || lower === "command" || lower === "shell" || lower === "exec") {
    return toolArgs
  }
  if (args.length === 0) return name
  if (args.toLowerCase().startsWith(`${lower} `)) return args
  return `${name} ${args}`
}
