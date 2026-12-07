import type { Html } from "effect/ui/html"
import type { ActivityItem, ChatMessage } from "@openagentsinc/shared/wire.ts"
import { ExecutionRail, type RailItem, type RailStepState } from "../ExecutionRail.ts"
import type { IconName } from "../Icon.ts"
import { type ActivityCategory, classifyActivityItem } from "./ActivityGroup.ts"

/**
 * The Structure view (docs/design/DESIGN-SYSTEM.md §5.9).
 *
 * One thread as a typed rail: a glyph tile, a type word, one line of content
 * and `>`, which opens that point in the stream. Every row comes from a real
 * message or tool call. A dotted segment marks a gap of more than 10 minutes.
 */

export interface ThreadStructureRow {
  readonly kind: "row"
  readonly id: string
  /** The message the row opens. */
  readonly messageId: string
  readonly messageIndex: number
  /** One word: `Prompt`, `Read`, `Edit`, `Run`, `Reply`. */
  readonly type: string
  readonly icon: IconName
  readonly content: string
  readonly state: RailStepState
}

export interface ThreadStructureGap {
  readonly kind: "gap"
  readonly id: string
  readonly minutes: number
}

export type ThreadStructureItem = ThreadStructureRow | ThreadStructureGap

export const THREAD_STRUCTURE_GAP_MS = 10 * 60 * 1000

// Reasoning and interim prose are the stream itself, not steps.
const stepTypes: Partial<Record<ActivityCategory, string>> = {
  exec: "Run",
  read: "Read",
  edit: "Edit",
  write: "Write",
  search: "Search",
  glob: "Search",
  web: "Web",
  subagent: "Agent"
}

const firstLine = (text: string): string => {
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.length > 0) return trimmed
  }
  return ""
}

const activityOf = (message: ChatMessage): ReadonlyArray<ActivityItem> =>
  message.activity !== undefined && message.activity.length > 0
    ? message.activity
    : message.tools.map((tool) => ({
      id: tool.id,
      kind: tool.kind,
      command: tool.command,
      path: tool.path,
      found: tool.found,
      exit: tool.exit,
      timedOut: tool.timedOut,
      output: tool.output
    }))

/** The typed rows of a thread, in order, with a gap wherever more than 10 minutes pass. */
export const threadStructureItems = (
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ThreadStructureItem> => {
  const items: Array<ThreadStructureItem> = []
  let lastAtMs: number | undefined

  const mark = (id: string, atMs: number | undefined) => {
    if (atMs === undefined) return
    if (lastAtMs !== undefined && atMs - lastAtMs > THREAD_STRUCTURE_GAP_MS) {
      items.push({ kind: "gap", id: `gap-${id}`, minutes: Math.round((atMs - lastAtMs) / 60000) })
    }
    lastAtMs = atMs
  }

  messages.forEach((message, messageIndex) => {
    const at = { messageId: message.id, messageIndex }
    if (message.role === "user") {
      const content = firstLine(message.text)
      if (content.length === 0) return
      mark(message.id, message.startedAtMs)
      items.push({
        kind: "row",
        id: message.id,
        ...at,
        type: "Prompt",
        icon: "message-square",
        content,
        state: "done"
      })
      return
    }

    mark(message.id, message.startedAtMs)
    let open: { row: ThreadStructureRow; targets: Array<string> } | undefined
    for (const item of activityOf(message)) {
      const row = classifyActivityItem(item)
      const type = stepTypes[row.category]
      if (type === undefined) continue
      mark(item.id, item.startedAtMs)
      const state: RailStepState = row.running ? "running" : row.failed ? "failed" : "done"
      const target = row.target.length > 0 ? row.target : row.verb
      const last = items[items.length - 1]
      if (open !== undefined && last === open.row && open.row.type === type && state === "done" && open.row.state === "done") {
        // Consecutive steps of one type read as one row.
        if (!open.targets.includes(target)) open.targets.push(target)
        const merged: ThreadStructureRow = { ...open.row, content: open.targets.join(", ") }
        items[items.length - 1] = merged
        open = { row: merged, targets: open.targets }
        continue
      }
      const next: ThreadStructureRow = {
        kind: "row",
        id: `${message.id}-${item.id}`,
        ...at,
        type,
        icon: row.icon,
        content: target,
        state
      }
      items.push(next)
      open = { row: next, targets: [target] }
    }

    const reply = firstLine(message.text)
    if (reply.length > 0) {
      items.push({
        kind: "row",
        id: `${message.id}-reply`,
        ...at,
        type: "Reply",
        icon: "corner-down-left",
        content: reply,
        state: message.streaming ? "running" : "done"
      })
    }
  })
  return items
}

export interface ThreadStructureOptions<Msg> {
  readonly messages: ReadonlyArray<ChatMessage>
  /** Opens that point in the stream. */
  readonly onOpen: (target: { readonly messageId: string; readonly messageIndex: number }) => Msg
  readonly testId?: string | undefined
}

export const ThreadStructure = <Msg>(h: Html.H<Msg>, options: ThreadStructureOptions<Msg>) => {
  const rows = threadStructureItems(options.messages)
  const byId = new Map<string, ThreadStructureRow>()
  const items: Array<RailItem<Msg>> = rows.map((item) => {
    if (item.kind === "gap") {
      return { kind: "gap", id: item.id, label: `${item.minutes} minutes later` }
    }
    byId.set(item.id, item)
    return {
      id: item.id,
      title: item.type,
      state: item.state,
      type: item.type,
      icon: item.icon,
      content: item.content
    }
  })
  return ExecutionRail(h, {
    label: "Structure",
    form: "typed",
    items,
    onOpen: (id) => {
      const row = byId.get(id)
      return options.onOpen({
        messageId: row?.messageId ?? "",
        messageIndex: row?.messageIndex ?? 0
      })
    },
    testId: options.testId ?? "thread-structure"
  })
}
