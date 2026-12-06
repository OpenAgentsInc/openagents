// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 module for composer external delegate command parsing, #14285 / #14344).
import { Schema } from "effect"

export type ExternalDelegateId = "claude" | "antigravity"
export type ComposerDelegatePermissionMode = "default" | "acceptEdits" | "plan" | "auto"
export type ComposerDelegateEffort = "low" | "medium" | "high" | "xhigh" | "max"

export const ComposerExternalDelegate = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  mention: Schema.String,
  slashCommand: Schema.Literals([
    "plan",
    "compact",
    "side",
    "btw",
    "clear",
    "model",
    "tbench",
    "claude",
    "agy",
    "antigravity",
    "delegate"
  ]),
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
    command: "agy" as const,
    label: "/agy",
    description: "Delegate a coding task directly to Google Antigravity (ACP)",
    usage: "/agy [--worktree] [--model <id>] [--effort <level>] [--plan|--auto] <task>"
  },
  {
    command: "delegate" as const,
    label: "/delegate",
    description: "Delegate a task to an enabled external agent (/delegate claude|agy <task>)",
    usage: "/delegate <claude|agy> [--worktree] [--model <id>] <task>"
  }
] as const

export type ParsedComposerDelegateCommand =
  | {
      readonly kind: "direct"
      readonly delegateId: ExternalDelegateId
      readonly task: string
      readonly description: string
      readonly worktree?: boolean | string | undefined
      readonly model?: string | undefined
      readonly effort?: ComposerDelegateEffort | undefined
      readonly permissionMode?: ComposerDelegatePermissionMode | undefined
    }
  | {
      readonly kind: "direct_missing_task"
      readonly delegateId: ExternalDelegateId
    }
  | {
      readonly kind: "inline_mention"
      readonly delegateId: ExternalDelegateId
      readonly prompt: string
    }

const isDelegateEffort = (raw: string): raw is ComposerDelegateEffort =>
  raw === "low" || raw === "medium" || raw === "high" || raw === "xhigh" || raw === "max"

const parseDelegateFlagsAndTask = (
  rawBody: string
): {
  readonly task: string
  readonly worktree?: boolean | string | undefined
  readonly model?: string | undefined
  readonly effort?: ComposerDelegateEffort | undefined
  readonly permissionMode?: ComposerDelegatePermissionMode | undefined
} => {
  let rest = rawBody.trim()
  let worktree: boolean | string | undefined
  let model: string | undefined
  let effort: ComposerDelegateEffort | undefined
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
    const effortEq = /^--effort=(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (effortEq) {
      const candidate = effortEq[1]!.trim().toLowerCase()
      if (isDelegateEffort(candidate)) effort = candidate
      rest = (effortEq[2] ?? "").trim()
      continue
    }
    const effortSpace = /^--effort\s+(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (effortSpace) {
      const candidate = effortSpace[1]!.trim().toLowerCase()
      if (isDelegateEffort(candidate)) effort = candidate
      rest = (effortSpace[2] ?? "").trim()
      continue
    }
    const planFlag = /^--plan(?:\s+([\s\S]*))?$/.exec(rest)
    if (planFlag) {
      permissionMode = "plan"
      rest = (planFlag[1] ?? "").trim()
      continue
    }
    const autoFlag = /^--auto(?:\s+([\s\S]*))?$/.exec(rest)
    if (autoFlag) {
      permissionMode = "auto"
      rest = (autoFlag[1] ?? "").trim()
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
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

const deriveDelegateDescription = (task: string, delegateId: ExternalDelegateId): string => {
  const fallback = delegateId === "antigravity" ? "Antigravity delegate" : "Claude Code delegate"
  const firstLine = task.split(/\r?\n/)[0]?.trim() ?? ""
  if (firstLine.length <= 64) return firstLine || fallback
  return `${firstLine.slice(0, 61).trimEnd()}…`
}

const buildDirectParsed = (
  delegateId: ExternalDelegateId,
  rawBody: string
): ParsedComposerDelegateCommand => {
  const parsed = parseDelegateFlagsAndTask(rawBody)
  if (parsed.task.length === 0) {
    return { kind: "direct_missing_task", delegateId }
  }
  return {
    kind: "direct",
    delegateId,
    task: parsed.task,
    description: deriveDelegateDescription(parsed.task, delegateId),
    ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
    ...(parsed.model ? { model: parsed.model } : {}),
    ...(parsed.effort ? { effort: parsed.effort } : {}),
    ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
  }
}

/**
 * Parses `/claude`, `/agy`, `/antigravity`, `/delegate claude|agy|antigravity`,
 * leading `@claude` / `@agy` / `@antigravity`, or mid-prompt `@claude` / `@agy` / `@antigravity`
 * mentions for Desktop direct & agent-assisted delegation (#14285, #14344).
 */
export const parseComposerDelegateCommand = (
  rawPrompt: string
): ParsedComposerDelegateCommand | null => {
  const trimmed = rawPrompt.trim()
  if (trimmed.length === 0) return null

  const slashClaude = /^\/claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashClaude) {
    return buildDirectParsed("claude", slashClaude[1] ?? "")
  }

  const slashAgy = /^\/(?:agy|antigravity)(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashAgy) {
    return buildDirectParsed("antigravity", slashAgy[1] ?? "")
  }

  const slashDelegateClaude = /^\/delegate\s+claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashDelegateClaude) {
    return buildDirectParsed("claude", slashDelegateClaude[1] ?? "")
  }

  const slashDelegateAgy = /^\/delegate\s+(?:agy|antigravity)(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashDelegateAgy) {
    return buildDirectParsed("antigravity", slashDelegateAgy[1] ?? "")
  }

  const leadingClaude = /^@claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (leadingClaude) {
    return buildDirectParsed("claude", leadingClaude[1] ?? "")
  }

  const leadingAgy = /^@(?:agy|antigravity)(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (leadingAgy) {
    return buildDirectParsed("antigravity", leadingAgy[1] ?? "")
  }

  if (/(?:^|[\s(])@(?:agy|antigravity)(?=$|[\s.,:;!?)\]])/i.test(trimmed)) {
    return {
      kind: "inline_mention",
      delegateId: "antigravity",
      prompt: trimmed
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
