import { Schema } from "effect"

export const ComposerSlashCommandName = Schema.Literals([
  "plan",
  "compact",
  "side",
  "btw",
  "clear",
  "model",
  "settings",
  "infer",
  "exec",
  "tbench",
  "docs",
  "ask",
  "email",
  "slack",
  "remember",
  "consult",
  "surface",
  "claude",
  "agy",
  "antigravity",
  "delegate"
])
export type ComposerSlashCommandName = typeof ComposerSlashCommandName.Type

export interface ComposerSlashCommandDef {
  readonly command: ComposerSlashCommandName
  readonly label: string
  readonly description: string
  readonly usage: string
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<ComposerSlashCommandDef> = [
  {
    command: "plan",
    label: "/plan",
    description: "Switch to Plan mode for read-only exploration and step-by-step planning",
    usage: "/plan [task]"
  },
  {
    command: "compact",
    label: "/compact",
    description: "Summarize and compact conversation context",
    usage: "/compact [focus]"
  },
  {
    command: "docs",
    label: "/docs",
    description: "Open or draft a living team doc alongside this conversation",
    usage: "/docs [prompt]"
  },
  {
    command: "side",
    label: "/side",
    description: "Ask a side question in the right panel without interrupting this thread",
    usage: "/side [question]"
  },
  {
    command: "btw",
    label: "/btw",
    description: "Quick side chat beside the current thread (alias for /side)",
    usage: "/btw [question]"
  },
  {
    command: "clear",
    label: "/clear",
    description: "Clear draft or start a fresh conversation",
    usage: "/clear"
  },
  {
    command: "model",
    label: "/model",
    description: "Switch the active model or pick a model for the next turn",
    usage: "/model [name]"
  },
  {
    command: "settings",
    label: "/settings",
    description: "Inspect or update settings in chat (approvals, activity, notifications, voice, model, host)",
    usage: "/settings [approvals|activity|notifications|voice|model|host] [value]"
  },
  {
    command: "infer",
    label: "/infer",
    description: "Route Agent Q inference to a connected Tailscale GPU host or back to this computer",
    usage: "/infer [list | status | local | auto | <host> | qualify [host]]"
  },
  {
    command: "exec",
    label: "/exec",
    description: "Choose which computer and directory Agent Q executes tools in",
    usage: "/exec [list | status | local | <host> [path]]"
  },
  {
    command: "tbench",
    label: "/tbench",
    description: "Load a Terminal-Bench container task for Agent Q practice with live status & verifier",
    usage: "/tbench [task | random | list | verify | status | reset | stop]"
  },
  {
    command: "ask",
    label: "/ask",
    description: "Create a structured decision card from session context to unblock this thread",
    usage: "/ask [@teammate] [question]"
  },
  {
    command: "email",
    label: "/email",
    description: "Send an [ASK] decision digest email with 1-click choices linked to this session",
    usage: "/email <recipient@domain> [question]"
  },
  {
    command: "slack",
    label: "/slack",
    description: "Post an [ASK] decision card to Slack and route replies back to this session",
    usage: "/slack <#channel|@handle> [question]"
  },
  {
    command: "remember",
    label: "/remember",
    description: "Save a standing instruction across sessions, projects, or team memory",
    usage: "/remember [--scope user|project|team] <instruction>"
  },
  {
    command: "consult",
    label: "/consult",
    description: "Consult a teammate's authorized agent context under DisclosurePolicy",
    usage: "/consult <@teammate> <question>"
  },
  {
    command: "surface",
    label: "/surface",
    description: "Publish an interactive MCP App decision surface into the Project Library",
    usage: "/surface <title> :: <prompt or options>"
  }
]
