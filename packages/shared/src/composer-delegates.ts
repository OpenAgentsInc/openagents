// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 module for composer external delegate command parsing, #14285).
import { Schema } from "effect"

export type ComposerDelegatePermissionMode = "default" | "acceptEdits" | "plan"

export const ComposerExternalDelegate = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  mention: Schema.String,
  slashCommand: Schema.Literals(["plan", "compact", "side", "btw", "clear", "model", "claude", "delegate"]),
  detail: Schema.String
})
export type ComposerExternalDelegate = typeof ComposerExternalDelegate.Type

export const EXTERNAL_DELEGATE_SLASH_COMMANDS = [
  {
    command: "claude" as const,
    label: "/claude",
    description: "Delegate a coding task directly to local Claude Code (Agent SDK)",
    usage: "/claude [--worktree] [--model <id>] [--plan] <task>"
  },
  {
    command: "delegate" as const,
    label: "/delegate",
    description: "Delegate a task to an enabled external agent (e.g. /delegate claude <task>)",
    usage: "/delegate claude [--worktree] [--model <id>] <task>"
  }
] as const

export type ParsedComposerDelegateCommand =
  | {
      readonly kind: "direct"
      readonly delegateId: "claude"
      readonly task: string
      readonly description: string
      readonly worktree?: boolean | string | undefined
      readonly model?: string | undefined
      readonly permissionMode?: ComposerDelegatePermissionMode | undefined
    }
  | {
      readonly kind: "direct_missing_task"
      readonly delegateId: "claude"
    }
  | {
      readonly kind: "inline_mention"
      readonly delegateId: "claude"
      readonly prompt: string
    }

const parseDelegateFlagsAndTask = (
  rawBody: string
): {
  readonly task: string
  readonly worktree?: boolean | string | undefined
  readonly model?: string | undefined
  readonly permissionMode?: ComposerDelegatePermissionMode | undefined
} => {
  let rest = rawBody.trim()
  let worktree: boolean | string | undefined
  let model: string | undefined
  let permissionMode: ComposerDelegatePermissionMode | undefined

  while (rest.startsWith("--")) {
    const wtEq = /^--worktree=(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (wtEq) {
      worktree = wtEq[1]!.trim()
      rest = (wtEq[2] ?? "").trim()
      continue
    }
    const wtBare = /^--worktree(?:\s+([\s\S]*))?$/.exec(rest)
    if (wtBare) {
      worktree = true
      rest = (wtBare[1] ?? "").trim()
      continue
    }
    const noWt = /^--no-worktree(?:\s+([\s\S]*))?$/.exec(rest)
    if (noWt) {
      worktree = false
      rest = (noWt[1] ?? "").trim()
      continue
    }
    const modelEq = /^--model=(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (modelEq) {
      model = modelEq[1]!.trim()
      rest = (modelEq[2] ?? "").trim()
      continue
    }
    const modelSpace = /^--model\s+(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (modelSpace) {
      model = modelSpace[1]!.trim()
      rest = (modelSpace[2] ?? "").trim()
      continue
    }
    const planFlag = /^--plan(?:\s+([\s\S]*))?$/.exec(rest)
    if (planFlag) {
      permissionMode = "plan"
      rest = (planFlag[1] ?? "").trim()
      continue
    }
    const acceptEditsFlag = /^--accept-edits(?:\s+([\s\S]*))?$/.exec(rest)
    if (acceptEditsFlag) {
      permissionMode = "acceptEdits"
      rest = (acceptEditsFlag[1] ?? "").trim()
      continue
    }
    break
  }

  return {
    task: rest,
    ...(worktree !== undefined ? { worktree } : {}),
    ...(model ? { model } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

const deriveDelegateDescription = (task: string): string => {
  const firstLine = task.split(/\r?\n/)[0]?.trim() ?? ""
  if (firstLine.length <= 64) return firstLine || "Claude Code delegate"
  return `${firstLine.slice(0, 61).trimEnd()}…`
}

/**
 * Parses `/claude <task>`, `/delegate claude <task>`, leading `@claude <task>`,
 * or mid-prompt `@claude` mentions for Desktop direct & agent-assisted delegation (#14285).
 */
export const parseComposerDelegateCommand = (
  rawPrompt: string
): ParsedComposerDelegateCommand | null => {
  const trimmed = rawPrompt.trim()
  if (trimmed.length === 0) return null

  const slashClaude = /^\/claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashClaude) {
    const parsed = parseDelegateFlagsAndTask(slashClaude[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  const slashDelegateClaude = /^\/delegate\s+claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashDelegateClaude) {
    const parsed = parseDelegateFlagsAndTask(slashDelegateClaude[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  const leadingMention = /^@claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (leadingMention) {
    const parsed = parseDelegateFlagsAndTask(leadingMention[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  if (/(?:^|[\s(])@claude(?=$|[\s.,:;!?)\]])/i.test(trimmed)) {
    return {
      kind: "inline_mention",
      delegateId: "claude",
      prompt: trimmed
    }
  }

  return null
}
