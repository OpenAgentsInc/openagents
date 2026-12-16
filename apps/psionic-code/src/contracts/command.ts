/**
 * Layer 1 — Slash command contract unifying built-in commands, skills, and custom `.md` commands.
 */
import fs from "node:fs"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"

export const CommandKind = Schema.Literals(["prompt", "local", "local-tui"])
export type CommandKind = typeof CommandKind.Type

export const CommandModalId = Schema.Literals([
  "model",
  "theme",
  "config",
  "mcp",
  "find",
  "context",
  "doctor",
  "btw",
  "copy",
  "rewind",
  "plan",
  "permissions",
  "tasks",
  "diff",
  "plugin",
  "plugins",
  "keybindings",
  "resume",
  "help",
  "shortcuts",
  "hooks",
  "agents",
  "skills",
  "memory",
  "sandbox",
  "team",
  "export",
  "voice",
  "ide",
  "stats",
  "terminal-setup",
  "output-style",
  "color",
  "search",
  "history-search"
])
export type CommandModalId = typeof CommandModalId.Type

export const CommandDescriptor = Schema.Struct({
  name: Schema.NonEmptyString,
  kind: CommandKind,
  description: Schema.NonEmptyString,
  argumentHint: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  submitImmediately: Schema.optionalKey(Schema.Boolean),
  modal: Schema.optionalKey(CommandModalId)
})
export type CommandDescriptor = typeof CommandDescriptor.Type

export const ParsedSlashCommand = Schema.Struct({
  name: Schema.NonEmptyString,
  args: Schema.String
})
export type ParsedSlashCommand = typeof ParsedSlashCommand.Type

export const TRUST_COMMAND_DESCRIPTOR: CommandDescriptor = {
  name: "trust",
  kind: "local",
  description: "Inspect, grant, or revoke workspace trust for repo settings and MCP servers",
  argumentHint: "[status|grant|revoke]"
}

const ALL_BUILTIN_COMMANDS: ReadonlyArray<CommandDescriptor> = [
  {
    name: "help",
    kind: "local",
    description: "Show available slash commands and keybindings",
    submitImmediately: true,
    modal: "help"
  },
  {
    name: "model",
    kind: "local-tui",
    description: cloudCapabilities.cloudEnabled
      ? "List or switch across Cloud, Custom, and Local Psionic models"
      : "List or switch active local Psionic models",
    argumentHint: "[id|#]",
    aliases: ["models"],
    modal: "model"
  },
  ...(cloudCapabilities.cloudEnabled
    ? ([
        {
          name: "provider",
          kind: "local-tui",
          description:
            "Register or list custom providers (~/.openagents/psionic-code/providers.json)",
          argumentHint: "[list|add|remove]",
          aliases: ["providers"]
        }
      ] as const)
    : []),
  {
    name: "mode",
    kind: "local",
    description: cloudCapabilities.cloudEnabled
      ? "Switch execution mode (auto|cloud|local) or permission mode"
      : "Switch tool permission mode (local Psionic execution)",
    argumentHint: cloudCapabilities.cloudEnabled
      ? "[auto|cloud|local|plan|ask]"
      : "[auto|plan|ask|manual|acceptEdits|dontAsk|bypassPermissions]"
  },
  {
    name: "resume",
    kind: "local-tui",
    description: "Open interactive session picker or resume a saved session by ID",
    argumentHint: "[id|#]",
    submitImmediately: true,
    modal: "resume"
  },
  {
    name: "sessions",
    kind: "local",
    description: "List saved sessions for this workspace",
    submitImmediately: true
  },
  {
    name: "fork",
    kind: "local",
    description: "Fork the current conversation into a new session file",
    submitImmediately: true
  },
  {
    name: "compact",
    kind: "local",
    description: "Condense conversation history into a summary to save context tokens",
    argumentHint: "[focus]"
  },
  {
    name: "find",
    kind: "local",
    description: "Search lines in the current session transcript",
    argumentHint: "<text>",
    modal: "find"
  },
  {
    name: "diff",
    kind: "local",
    description: "Show colored git diff for the current workspace",
    argumentHint: "[--staged]",
    submitImmediately: true,
    modal: "diff"
  },
  ...(tbenchCapabilities.tbenchEnabled
    ? ([
        {
          name: "bench",
          kind: "local",
          description: "Load & run Terminal-Bench tasks live in Docker (alias: /tbench)",
          argumentHint: "[task|list|random|load|verify|status|reset|stop|sync]",
          aliases: ["tbench", "tb", "terminal-bench"]
        }
      ] as const)
    : []),
  {
    name: "rsi",
    kind: "local",
    description: "Recursively self-improve a repo, agent, operator, or workflow",
    argumentHint: cloudCapabilities.cloudEnabled
      ? "[objective|status|scorecard|run-shift|pause|resume|cap|mine|clear]"
      : "[objective|status|scorecard|pause|resume|mine|clear]"
  },
  {
    name: "export",
    kind: "local",
    description: "Export session as ATIF-v1.8 (--atif|--jsonl|--md, --no-redact)",
    argumentHint: "[path] [--atif|--jsonl|--md]",
    modal: "export"
  },
  {
    name: "theme",
    kind: "local-tui",
    description: "Switch TUI color theme (dark, light, daltonized, ansi, none, or auto)",
    argumentHint: "[dark|light|dark-daltonized|light-daltonized|dark-ansi|light-ansi|none|auto]",
    modal: "theme"
  },
  {
    name: "config",
    kind: "local-tui",
    description: "Open interactive settings (editorMode, theme, screenMode, effort)",
    argumentHint: "[key value]",
    aliases: ["settings"],
    submitImmediately: true,
    modal: "config"
  },
  {
    name: "vim",
    kind: "local-tui",
    description: "Toggle Vim modal editing mode in the composer",
    argumentHint: "[on|off|status]",
    submitImmediately: true
  },
  {
    name: "tui",
    kind: "local-tui",
    description: "Switch TUI screen mode (fullscreen alternate-screen or classic split-footer)",
    argumentHint: "[fullscreen|classic|split-footer]"
  },
  {
    name: "harness",
    kind: "local",
    description: "Inspect or switch PQ4A in-decoder harness profile",
    argumentHint: "off|fast|balanced|peak|auto"
  },
  ...(cloudCapabilities.cloudEnabled
    ? [
        {
          name: "decision",
          kind: "local" as const,
          description: "Inspect or configure Nemotron-3.5-Decision safety & routing gate",
          argumentHint: "status|on|off|layout|url|receipts|trace|manifest"
        }
      ]
    : []),
  {
    name: "effort",
    kind: "local",
    description: cloudCapabilities.cloudEnabled
      ? "Set reasoning level for cloud and local models"
      : "Set reasoning level for local Psionic models",
    argumentHint: "[off|low|medium|high|xhigh|auto]"
  },
  {
    name: "memory",
    kind: "local",
    description: "Inspect, remember, revise, forget, or verify hash-chained persistent memory",
    argumentHint: "list|remember|revise|forget|verify",
    modal: "memory"
  },
  {
    name: "codemode",
    kind: "local",
    description: "Toggle opt-in programmatic execute_batch tool (Code Mode)",
    argumentHint: "on|off|status"
  },
  {
    name: "tools",
    kind: "local",
    description: "List active workspace tools or switch tool surface (lean|all)",
    argumentHint: "[lean|all]",
    submitImmediately: true
  },
  {
    name: "agents",
    kind: "local",
    description: "List built-in subagent profiles or set default subagent model/effort",
    argumentHint: "[model|effort <value>]",
    submitImmediately: true,
    modal: "agents"
  },
  {
    name: "coordinator",
    kind: "local",
    description: "Toggle Coordinator Mode (4-phase multi-agent orchestration; no direct edit/write/bash)",
    argumentHint: "[on|off|status]",
    submitImmediately: true
  },
  {
    name: "mcp",
    kind: "local-tui",
    description: "Inspect, connect, or disconnect MCP servers and deferred tools",
    argumentHint: "[status|connect|disconnect|refresh]",
    modal: "mcp"
  },
  {
    name: "skills",
    kind: "local",
    description: "List discovered skills and custom slash commands",
    submitImmediately: true,
    modal: "skills"
  },
  {
    name: "reload-plugins",
    kind: "local",
    description:
      "Reload declarative plugins and hot-swap commands, skills, agents, hooks, MCP, and output styles",
    submitImmediately: true
  },
  {
    name: "output-style",
    kind: "local-tui",
    description: "List or switch cache-safe Markdown output styles (default, concise, explanatory, learning)",
    argumentHint: "[list|default|concise|explanatory|learning|<name>]",
    modal: "output-style"
  },
  {
    name: "goal",
    kind: "local",
    description: "Run an autonomous multi-turn thread goal",
    argumentHint: "[<objective>|edit|pause|resume|clear]"
  },
  {
    name: "persistent",
    kind: "local",
    description: "Toggle persistent multi-turn execution mode",
    argumentHint: "[on|off|status]",
    submitImmediately: true
  },
  {
    name: "todos",
    kind: "local",
    description: "Show current session todo checklist",
    submitImmediately: true
  },
  {
    name: "tasks",
    kind: "local",
    description: "List, tail, or stop background tasks (Ctrl+B to background)",
    argumentHint: "[list|tail <id>|stop <id>]",
    submitImmediately: true,
    modal: "tasks"
  },
  {
    name: "cron",
    kind: "local",
    description: "List or delete scheduled session and durable workspace cron tasks",
    argumentHint: "[list|delete <id>]",
    submitImmediately: true
  },
  {
    name: "workflows",
    kind: "local",
    description: "List or inspect deterministic replayable workflow runs",
    argumentHint: "[list|inspect <runId>]",
    submitImmediately: true
  },
  {
    name: "permissions",
    kind: "local-tui",
    description: "Inspect or change permission mode and rules (Shift+Tab)",
    argumentHint: "[auto|plan|ask|manual|acceptEdits|dontAsk|bypassPermissions]",
    aliases: ["perm", "permission"],
    modal: "permissions"
  },
  {
    name: "hooks",
    kind: "local",
    description: "Inspect active lifecycle hook snapshot or reload from settings",
    argumentHint: "[status|reload]",
    submitImmediately: true,
    modal: "hooks"
  },
  {
    name: "sandbox",
    kind: "local",
    description: "Inspect or toggle host OS shell sandbox (status|on|off)",
    argumentHint: "[status|on|off]",
    submitImmediately: true,
    modal: "sandbox"
  },
  ...(isWorkspaceTrustFeatureEnabled() ? ([TRUST_COMMAND_DESCRIPTOR] as const) : []),
  ...(cloudCapabilities.remoteEnabled
    ? ([
        {
          name: "remote-control",
          kind: "local",
          description: "Inspect, start, or stop bidirectional remote control bridge",
          argumentHint: "[status|start|stop]",
          submitImmediately: true
        }
      ] as const)
    : []),
  {
    name: "checkpoint",
    kind: "local",
    description: "Save a git workspace checkpoint",
    argumentHint: "[label]"
  },
  {
    name: "checkpoints",
    kind: "local",
    description: "List saved git workspace checkpoints",
    submitImmediately: true
  },
  {
    name: "rewind",
    kind: "local-tui",
    description: "Rewind workspace files and conversation (--code-only|--conversation-only|--both)",
    argumentHint: "[n|id] [--code-only|--conversation-only|--both]",
    aliases: ["undo"],
    modal: "rewind"
  },
  ...(cloudCapabilities.cloudEnabled
    ? ([
        {
          name: "login",
          kind: "local",
          description: "Log in to OpenAgents Cloud (browser, email code, or API key)",
          argumentHint: "[email|key]"
        },
        {
          name: "logout",
          kind: "local",
          description: "Log out of OpenAgents Cloud",
          submitImmediately: true
        },
        {
          name: "whoami",
          kind: "local",
          description: "Show logged-in OpenAgents account and USD credits",
          submitImmediately: true
        }
      ] as const)
    : []),
  {
    name: "status",
    kind: "local",
    description: cloudCapabilities.cloudEnabled
      ? "Show active mode, account, provider, sandbox, and workspace state"
      : "Show active local Psionic mode, model, sandbox, and workspace state",
    submitImmediately: true
  },
  {
    name: "usage",
    kind: "local",
    description: cloudCapabilities.cloudEnabled
      ? "Show token, prompt-cache, and USD credit usage"
      : "Show token, prompt-cache, and local Psionic throughput usage",
    submitImmediately: true
  },
  {
    name: "plan",
    kind: "local-tui",
    description: "Inspect, open, exit, or start a Plan Mode drafting session",
    argumentHint: "[open|status|off|<description>]",
    modal: "plan"
  },
  {
    name: "context",
    kind: "local-tui",
    description: "Inspect context window token breakdown by category",
    submitImmediately: true,
    modal: "context"
  },
  {
    name: "doctor",
    kind: "local-tui",
    description: "Run local Psionic environment and configuration health checks",
    argumentHint: "[--verbose|--json]",
    submitImmediately: true,
    modal: "doctor"
  },
  {
    name: "init",
    kind: "prompt",
    description: "Analyze this repository and scaffold or update AGENTS.md",
    argumentHint: "[instructions]",
    submitImmediately: true
  },
  {
    name: "btw",
    kind: "local-tui",
    description: "Ask an ephemeral side question without mutating conversation history",
    argumentHint: "<question>",
    modal: "btw"
  },
  {
    name: "cost",
    kind: "local",
    description: "Show local session tokens, prompt-cache hits, duration, and lines changed",
    submitImmediately: true
  },
  {
    name: "files",
    kind: "local",
    description: "List files currently tracked in the session context cache",
    submitImmediately: true
  },
  {
    name: "rename",
    kind: "local",
    description: "Rename the current session title",
    argumentHint: "<name>"
  },
  {
    name: "add-dir",
    kind: "local",
    description: "Authorize an additional workspace directory for this session",
    argumentHint: "<path>"
  },
  {
    name: "review",
    kind: "prompt",
    description: "Review uncommitted git changes or a branch diff for bugs and regressions",
    argumentHint: "[target|focus]",
    submitImmediately: true
  },
  {
    name: "security-review",
    kind: "prompt",
    description: "Run a structured security audit on workspace changes",
    argumentHint: "[target|focus]",
    submitImmediately: true
  },
  {
    name: "copy",
    kind: "local-tui",
    description: "Copy the last assistant response or pick a fenced code block",
    argumentHint: "[code|<index>]",
    submitImmediately: true,
    modal: "copy"
  },
  {
    name: "keybindings",
    kind: "local-tui",
    description: "Inspect or scaffold custom TUI keybindings",
    argumentHint: "[status|init|path]",
    submitImmediately: true,
    modal: "keybindings"
  },
  {
    name: "plugin",
    kind: "local-tui",
    description: "Inspect loaded plugins, LSP/MCP/command contributions, or reload plugins",
    argumentHint: "[list|status|reload]",
    aliases: ["plugins"],
    submitImmediately: true,
    modal: "plugin"
  },
  {
    name: "team",
    kind: "local-tui",
    description: "Inspect or manage multi-agent team roster, mailbox, and shared tasks",
    argumentHint: "[status|list|create <name>|delete <name>]",
    submitImmediately: true,
    modal: "team"
  },
  {
    name: "voice",
    kind: "local-tui",
    description: "Configure local Metal push-to-talk voice dictation (hold spacebar)",
    argumentHint: "[on|off|status|lang <code>]",
    submitImmediately: true,
    modal: "voice"
  },
  {
    name: "ide",
    kind: "local-tui",
    description: "Discover and connect to a local IDE companion bridge",
    argumentHint: "[connect|disconnect|status]",
    submitImmediately: true,
    modal: "ide"
  },
  {
    name: "stats",
    kind: "local-tui",
    description: "View cross-session local usage heatmap, streaks, and sparklines",
    submitImmediately: true,
    modal: "stats"
  },
  {
    name: "terminal-setup",
    kind: "local-tui",
    description: "Configure Shift+Enter, Kitty keyboard, and OSC notifications for your terminal",
    submitImmediately: true,
    modal: "terminal-setup"
  },
  {
    name: "version",
    kind: "local",
    description: "Show Psionic Code version, build profile, and local runtime info",
    submitImmediately: true
  },
  {
    name: "release-notes",
    kind: "local",
    description: "Show Psionic Code release notes and What's New highlights",
    aliases: ["whats-new", "changelog"],
    submitImmediately: true
  },
  {
    name: "feedback",
    kind: "local",
    description: "Generate a local redacted bug report and GitHub issue link (zero telemetry)",
    aliases: ["bug"],
    argumentHint: "[summary]"
  },
  {
    name: "color",
    kind: "local-tui",
    description: "Pick session accent color (default, cyan, violet, emerald, amber, rose, blue)",
    argumentHint: "[default|cyan|violet|emerald|amber|rose|blue]",
    modal: "color"
  },
  {
    name: "log",
    kind: "local",
    description: "Show path to this session's JSONL transcript",
    aliases: ["transcript"],
    submitImmediately: true
  },
  {
    name: "clear",
    kind: "local",
    description: "Clear conversation history",
    submitImmediately: true
  },
  {
    name: "exit",
    kind: "local",
    description: "Quit Psionic Code",
    aliases: ["quit", "q"],
    submitImmediately: true
  }
]

export const BUILTIN_COMMANDS: ReadonlyArray<CommandDescriptor> = ALL_BUILTIN_COMMANDS

const DEFAULT_KNOWN_COMMAND_NAMES: ReadonlySet<string> = (() => {
  const names = new Set<string>()
  for (const cmd of BUILTIN_COMMANDS) {
    names.add(cmd.name.toLowerCase())
    if (cmd.aliases) {
      for (const alias of cmd.aliases) {
        names.add(alias.toLowerCase())
      }
    }
  }
  return names
})()

const COMMON_POSIX_ROOT_PATHS = new Set([
  "/tmp",
  "/etc",
  "/var",
  "/usr",
  "/bin",
  "/sbin",
  "/opt",
  "/dev",
  "/proc",
  "/sys",
  "/lib",
  "/lib64",
  "/home",
  "/Users",
  "/Applications",
  "/Library",
  "/Volumes",
  "/System",
  "/private",
  "/root",
  "/mnt",
  "/srv",
  "/run"
])

export interface ParseSlashCommandOptions {
  /** Lowercase canonical names and aliases of all registered commands (built-ins + skills + custom). */
  readonly knownCommandNames?: ReadonlySet<string> | undefined
  /** Optional override for filesystem existence checks when disambiguating POSIX root paths. */
  readonly pathExists?: ((candidatePath: string) => boolean) | undefined
}

function isLikelyPosixPathToken(
  token: string,
  pathExists: (candidatePath: string) => boolean
): boolean {
  if (token.indexOf("/", 1) !== -1) {
    // Multi-segment POSIX path like `/usr/local/bin` or `/tmp/foo.txt`
    return true
  }
  if (COMMON_POSIX_ROOT_PATHS.has(token) || COMMON_POSIX_ROOT_PATHS.has(token.toLowerCase())) {
    return true
  }
  try {
    return pathExists(token)
  } catch {
    return false
  }
}

/**
 * Parse a raw user input line into a slash command if it starts with `/<name>`.
 * Returns `undefined` for ordinary prompts, bare `/`, or POSIX filesystem paths
 * (e.g. `/tmp`, `/etc`, `/usr/local/bin`) that do not match a registered command or alias.
 */
export function parseSlashCommand(
  input: string,
  options: ParseSlashCommandOptions = {}
): ParsedSlashCommand | undefined {
  const trimmed = input.trim()
  if (!trimmed.startsWith("/")) return undefined
  const match = /^\/([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return undefined
  const name = match[1]
  if (!name) return undefined

  const knownNames = options.knownCommandNames ?? DEFAULT_KNOWN_COMMAND_NAMES
  const lowerName = name.toLowerCase()
  if (!knownNames.has(lowerName)) {
    const firstToken = `/${name}`
    const pathExists = options.pathExists ?? fs.existsSync
    if (isLikelyPosixPathToken(firstToken, pathExists)) {
      return undefined
    }
  }

  return {
    name: lowerName,
    args: (match[2] ?? "").trim()
  }
}
