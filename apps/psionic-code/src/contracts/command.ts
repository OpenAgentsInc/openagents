/**
 * Layer 1 — Slash command contract unifying built-in commands, skills, and MCP prompts.
 */
import * as Schema from "effect/Schema"

export const CommandKind = Schema.Literals(["prompt", "local", "local-tui"])
export type CommandKind = typeof CommandKind.Type

export const CommandDescriptor = Schema.Struct({
  name: Schema.NonEmptyString,
  kind: CommandKind,
  description: Schema.NonEmptyString,
  argumentHint: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
})
export type CommandDescriptor = typeof CommandDescriptor.Type

export const ParsedSlashCommand = Schema.Struct({
  name: Schema.NonEmptyString,
  args: Schema.String
})
export type ParsedSlashCommand = typeof ParsedSlashCommand.Type

/**
 * Parse a raw user input line into a slash command if it starts with `/<name>`.
 * Returns `undefined` for ordinary prompts or bare `/` inputs.
 */
export function parseSlashCommand(input: string): ParsedSlashCommand | undefined {
  const trimmed = input.trim()
  if (!trimmed.startsWith("/")) return undefined
  const match = /^\/([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return undefined
  const name = match[1]
  if (!name) return undefined
  return {
    name,
    args: (match[2] ?? "").trim()
  }
}

export const BUILTIN_COMMANDS: ReadonlyArray<CommandDescriptor> = [
  { name: "help", kind: "local", description: "Show available slash commands and keybindings" },
  { name: "model", kind: "local-tui", description: "Select active Psionic or cloud model" },
  {
    name: "harness",
    kind: "local",
    description: "Inspect or switch PQ4A in-decoder harness profile",
    argumentHint: "off|fast|balanced|peak|auto"
  },
  {
    name: "decision",
    kind: "local",
    description: "Inspect or configure Nemotron-3.5-Decision safety & routing gate",
    argumentHint: "status|on|off|layout|url|receipts"
  },
  { name: "compact", kind: "local", description: "Compact conversation history into a summary" },
  {
    name: "permissions",
    kind: "local-tui",
    description: "Inspect or change permission mode and rules"
  },
  { name: "resume", kind: "local-tui", description: "Resume a previous session transcript" },
  {
    name: "rewind",
    kind: "local-tui",
    description: "Rewind conversation and file checkpoints",
    aliases: ["undo"]
  },
  {
    name: "mcp",
    kind: "local-tui",
    description: "Inspect connected MCP servers and deferred tools"
  },
  { name: "usage", kind: "local", description: "Show token, prompt-cache, and USD credit usage" },
  {
    name: "status",
    kind: "local",
    description: "Show active provider, sandbox, and workspace state"
  }
]
