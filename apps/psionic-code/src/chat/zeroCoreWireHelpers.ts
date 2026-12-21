/**
 * Zero-Core Turn & Wire Helpers (`ZC-01`, `#14968`).
 *
 * Replaces positional `turnMessages[0] === system` assumptions with role-aware
 * helpers so sessions with `0` active prompt/tool plugins (`systemPrompt === ""`,
 * `wireTools === []`) never clobber `turnMessages[0]` (the user's first message),
 * never emit `{ role: "system", content: "" }`, and never fire workspace-edit nudges
 * when mutating tools are disabled.
 */
import type { ChatMessage } from "./provider.ts"

const MUTATING_WORKSPACE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "patch",
  "apply_patch",
  "bash",
  "shell",
  "notebook_edit",
  "execute_batch"
])

export function splitOptionalLeadingSystemMessage<M extends { readonly role: string }>(
  messages: ReadonlyArray<M>
): {
  readonly systemMsg: M | undefined
  readonly nonSystem: ReadonlyArray<M>
} {
  if (messages.length > 0 && messages[0]?.role === "system") {
    return {
      systemMsg: messages[0],
      nonSystem: messages.slice(1)
    }
  }
  return {
    systemMsg: undefined,
    nonSystem: messages
  }
}

export function upsertOrPrependLeadingSystemBlock(
  turnMessages: Array<ChatMessage>,
  block: string,
  dynamicBoundary: string
): void {
  if (block.trim().length === 0) return
  const head = turnMessages[0]
  if (head && head.role === "system") {
    const currentSystem = head.content
    if (currentSystem.trim().length === 0) {
      turnMessages[0] = { role: "system", content: block }
      return
    }
    const separator = currentSystem.includes(dynamicBoundary)
      ? "\n\n"
      : `\n${dynamicBoundary}\n`
    turnMessages[0] = {
      role: "system",
      content: `${currentSystem}${separator}${block}`
    }
    return
  }
  turnMessages.unshift({
    role: "system",
    content: block
  })
}

export function hasMutatingWorkspaceTools(
  tools: ReadonlyArray<{ readonly name: string }>
): boolean {
  for (const tool of tools) {
    if (MUTATING_WORKSPACE_TOOL_NAMES.has(tool.name)) {
      return true
    }
  }
  return false
}
