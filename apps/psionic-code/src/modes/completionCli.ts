/**
 * Layer 3 — Shell completion script generator CLI (`psionic-code completion bash|zsh|fish`)
 * for Psionic Code v0.2 (`R2-30`).
 *
 * Emits strictly v0.2 local-Psionic CLI subcommands & flags — zero cloud/BYOK/remote/
 * updater/tbench subcommands or flags.
 */
import fs from "node:fs"
import path from "node:path"

export const SUPPORTED_COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const
export type CompletionShell = (typeof SUPPORTED_COMPLETION_SHELLS)[number]

export interface CompletionSubcommandSpec {
  readonly name: string
  readonly description: string
  readonly subcommands?: ReadonlyArray<CompletionSubcommandSpec> | undefined
}

export interface CompletionFlagSpec {
  readonly long: string
  readonly short?: string | undefined
  readonly description: string
  readonly values?: ReadonlyArray<string> | undefined
  readonly takesPath?: boolean | undefined
  readonly takesDir?: boolean | undefined
  readonly takesArg?: boolean | undefined
}

/**
 * Canonical v0.2 local-Psionic CLI subcommands (strictly excludes cloud/remote/updater).
 */
export const V02_CLI_SUBCOMMANDS: ReadonlyArray<CompletionSubcommandSpec> = [
  { name: "setup", description: "Run local Psionic PQ4A first-run setup wizard" },
  {
    name: "models",
    description: "List or install local Psionic model packs",
    subcommands: [
      { name: "list", description: "List installed and available local Psionic model packs" },
      { name: "install", description: "Download and install a local Psionic model pack" }
    ]
  },
  { name: "resume", description: "Resume a saved local session or import an ATIF trajectory" },
  { name: "export", description: "Export a saved session as ATIF-v1.8, JSONL, or Markdown" },
  { name: "replay-policy", description: "Replay ATIF-v1.8 traces under a PolicyManifest" },
  { name: "acp", description: "Run bidirectional ACP JSON-RPC 2.0 server over stdio" },
  {
    name: "mcp",
    description: "Manage MCP servers or run the built-in MCP stdio server",
    subcommands: [
      { name: "serve", description: "Run MCP stdio JSON-RPC 2.0 workspace tool server" },
      { name: "add", description: "Add an MCP server configuration" },
      { name: "add-json", description: "Add an MCP server from inline JSON" },
      { name: "remove", description: "Remove a configured MCP server" },
      { name: "list", description: "List configured MCP servers" },
      { name: "get", description: "Inspect a single MCP server configuration" },
      { name: "reset-project-choices", description: "Reset project-level MCP trust choices" }
    ]
  },
  { name: "doctor", description: "Run local Psionic runtime, tools, settings & MCP diagnostics" },
  {
    name: "plugin",
    description: "Validate, list, install, enable, or disable local plugins",
    subcommands: [
      { name: "validate", description: "Validate a local plugin directory manifest" },
      { name: "list", description: "List installed plugins" },
      { name: "install", description: "Install a plugin from path, repo, or marketplace" },
      { name: "uninstall", description: "Uninstall a plugin" },
      { name: "enable", description: "Enable an installed plugin" },
      { name: "disable", description: "Disable an installed plugin" },
      { name: "marketplace", description: "Manage local plugin marketplaces" }
    ]
  },
  {
    name: "completion",
    description: "Generate shell completion scripts for bash, zsh, or fish",
    subcommands: [
      { name: "bash", description: "Generate bash completion script" },
      { name: "zsh", description: "Generate zsh completion script" },
      { name: "fish", description: "Generate fish completion script" }
    ]
  },
  {
    name: "daemon",
    description: "Manage background loopback session daemon",
    subcommands: [
      { name: "start", description: "Start the loopback session daemon" },
      { name: "status", description: "Check daemon status" },
      { name: "stop", description: "Stop the running daemon" }
    ]
  },
  { name: "ps", description: "List sessions running on the managed daemon" },
  { name: "attach", description: "Attach to a managed daemon session stream" },
  { name: "logs", description: "Inspect buffered event logs for a daemon session" },
  { name: "stop", description: "Stop a managed daemon session" },
  { name: "respawn", description: "Respawn a managed daemon session" },
  { name: "rm", description: "Remove a managed daemon session" }
]

/**
 * Canonical v0.2 local-Psionic CLI flags (strictly excludes cloud/remote/updater/tbench flags).
 */
export const V02_CLI_FLAGS: ReadonlyArray<CompletionFlagSpec> = [
  { long: "--local", description: "Use local Psionic inference mode (default in v0.2)" },
  { long: "--server", description: "Connect via managed background daemon thin-client" },
  { long: "--standalone", description: "Run standalone single-process mode (bypass daemon)" },
  { long: "--model", short: "-m", description: "Select local Psionic model ID or alias", takesArg: true },
  { long: "--fallback-model", description: "Fallback local Psionic model on overload", takesArg: true },
  { long: "--subagent-model", description: "Default local model for subagents", takesArg: true },
  { long: "--base-url", description: "Explicit local Psionic loopback URL", takesArg: true },
  {
    long: "--harness",
    description: "PQ4A decoder harness profile",
    values: ["off", "fast", "balanced", "peak", "auto"]
  },
  {
    long: "--effort",
    description: "Local Psionic reasoning effort level",
    values: ["off", "low", "medium", "high", "xhigh", "max", "auto"]
  },
  {
    long: "--subagent-effort",
    description: "Default subagent reasoning effort level",
    values: ["off", "low", "medium", "high", "xhigh", "max", "auto", "inherit"]
  },
  {
    long: "--theme",
    description: "Color theme preset",
    values: [
      "dark",
      "light",
      "none",
      "auto",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi"
    ]
  },
  { long: "--fullscreen", description: "Run TUI in alternate-screen fullscreen mode" },
  { long: "--classic", description: "Run TUI in classic split-footer scrollback mode" },
  { long: "--split-footer", description: "Alias for --classic split-footer TUI mode" },
  { long: "--goal", description: "Start an autonomous multi-turn thread goal", takesArg: true },
  { long: "--goal-budget", description: "Token budget for --goal / --rsi", takesArg: true },
  { long: "--rsi", description: "Start a local recursive self-improvement loop", takesArg: true },
  { long: "--max-continuations", description: "Max automatic continuation turns", takesArg: true },
  { long: "--persistent", description: "Start session in persistent mode" },
  { long: "--coordinator", description: "Start session in multi-agent Coordinator Mode" },
  { long: "--policy", description: "Load a custom System One PolicyManifest JSON file", takesPath: true },
  { long: "--mcp", description: "Connect discovered MCP server(s)", takesArg: true },
  { long: "--mcp-config", description: "Load ephemeral MCP server JSON file or inline JSON", takesPath: true },
  { long: "--strict-mcp-config", description: "Ignore all discovered MCP configs except --mcp-config" },
  { long: "--add-dir", description: "Grant workspace tool access to an extra directory", takesDir: true },
  { long: "--agents", description: "Inline JSON object of custom subagent definitions", takesArg: true },
  { long: "--agent", description: "Run main thread with a named agent profile", takesArg: true },
  { long: "--plugin-dir", description: "Load session-only plugins from a directory", takesDir: true },
  { long: "--settings", description: "Inject ephemeral settings JSON file or inline JSON", takesPath: true },
  {
    long: "--setting-sources",
    description: "Restrict settings layers (user,project,local)",
    values: ["user", "project", "local", "user,project", "user,project,local"]
  },
  { long: "--worktree", short: "-w", description: "Start session in an isolated git worktree", takesArg: true },
  { long: "--tmux", description: "Launch worktree session in a tmux pane" },
  ...(typeof __PSIONIC_FEATURE_WORKSPACE_TRUST__ !== "undefined" &&
  __PSIONIC_FEATURE_WORKSPACE_TRUST__
    ? [{ long: "--trust-workspace", description: "Explicitly trust the current workspace" }]
    : []),
  { long: "--continue", short: "-c", description: "Continue the most recent session in cwd" },
  { long: "--resume", short: "-r", description: "Resume a saved session by ID or index", takesArg: true },
  { long: "--fork-session", description: "Fork a new session ID when resuming" },
  { long: "--session-id", description: "Pin an explicit session ID", takesArg: true },
  { long: "--name", short: "-n", description: "Set a display name for this session", takesArg: true },
  { long: "--no-session-persistence", description: "Disable saving session transcript to disk" },
  { long: "--system", description: "Replace default system prompt", takesArg: true },
  { long: "--system-prompt", description: "Replace default system prompt", takesArg: true },
  { long: "--append-system-prompt", description: "Append text to default system prompt", takesArg: true },
  { long: "--system-prompt-file", description: "Load replacement system prompt from file", takesPath: true },
  { long: "--append-system-prompt-file", description: "Append system prompt loaded from file", takesPath: true },
  {
    long: "--permission-mode",
    description: "Set tool permission mode",
    values: ["auto", "plan", "ask", "manual", "acceptEdits", "dontAsk", "bypassPermissions"]
  },
  {
    long: "--perm",
    description: "Alias for --permission-mode",
    values: ["auto", "plan", "ask", "manual", "acceptEdits", "dontAsk", "bypassPermissions"]
  },
  { long: "--allowedTools", description: "Allow tool pattern(s)", takesArg: true },
  { long: "--disallowedTools", description: "Deny tool pattern(s)", takesArg: true },
  { long: "--tools", description: "Restrict built-in tool set", takesArg: true },
  { long: "--dangerously-skip-permissions", description: "Bypass all permission prompts" },
  { long: "--allow-dangerously-skip-permissions", description: "Permit switching into bypassPermissions" },
  { long: "--permission-prompt-tool", description: "Delegate headless approvals to a named MCP tool", takesArg: true },
  { long: "--print", short: "-p", description: "Run a non-interactive headless prompt", takesArg: true },
  {
    long: "--output-format",
    description: "Headless output format",
    values: ["text", "json", "stream-json"]
  },
  {
    long: "--input-format",
    description: "Headless stdin format",
    values: ["text", "stream-json"]
  },
  { long: "--include-partial-messages", description: "Include streaming deltas in stream-json output" },
  { long: "--include-hook-events", description: "Include hook lifecycle events in stream-json output" },
  { long: "--json", description: "Emit JSON / stream-json output" },
  { long: "--json-schema", description: "JSON Schema or path for structured final output", takesPath: true },
  { long: "--max-turns", description: "Maximum turn cap in headless mode", takesArg: true },
  { long: "--cwd", description: "Working directory override", takesDir: true },
  { long: "--output", short: "-o", description: "Output file path", takesPath: true },
  {
    long: "--format",
    short: "-f",
    description: "Export format",
    values: ["atif", "jsonl", "md"]
  },
  { long: "--atif", description: "Export as ATIF-v1.8 JSON" },
  { long: "--jsonl", description: "Export as ATIF JSONL" },
  { long: "--md", description: "Export as Markdown" },
  { long: "--no-redact", description: "Skip default secret redaction on export" },
  { long: "--raw", description: "Alias for --no-redact on export" },
  { long: "--force", description: "Overwrite existing output file" },
  { long: "--traces", description: "Path to ATIF trace file or directory for replay-policy", takesPath: true },
  { long: "--since-seq", description: "Start streaming daemon events from sequence N", takesArg: true },
  { long: "--bare", description: "Isolated startup (skip settings, hooks, plugins & MCP)" },
  { long: "--verbose", description: "Enable verbose diagnostics" },
  { long: "--debug", short: "-d", description: "Enable debug logging", takesArg: true },
  { long: "--debug-file", description: "Write debug logs to a file", takesPath: true },
  { long: "--version", short: "-v", description: "Print version and exit" },
  { long: "--help", short: "-h", description: "Print help message and exit" }
]

export function isCompletionShell(value: string | undefined): value is CompletionShell {
  return value === "bash" || value === "zsh" || value === "fish"
}

function escapeSingleQuoted(text: string): string {
  return text.replace(/'/g, "'\\''")
}

function escapeZshDesc(text: string): string {
  return text.replace(/[':\\\[\]]/g, (ch) => (ch === "'" ? "'\\''" : `\\${ch}`))
}

export interface GenerateShellCompletionOptions {
  /** Binary names to bind completions for (default: `["psionic-code", "psi"]`). */
  readonly binNames?: ReadonlyArray<string> | undefined
}

function generateBashCompletion(binNames: ReadonlyArray<string>): string {
  const subcmds = V02_CLI_SUBCOMMANDS.map((s) => s.name).join(" ")
  const allFlags = V02_CLI_FLAGS.flatMap((f) => (f.short ? [f.short, f.long] : [f.long])).join(" ")

  const valueCases: Array<string> = []
  for (const flag of V02_CLI_FLAGS) {
    const patterns = flag.short ? `${flag.short}|${flag.long}` : flag.long
    if (flag.values && flag.values.length > 0) {
      valueCases.push(
        `    ${patterns})`,
        `      COMPREPLY=( $(compgen -W "${flag.values.join(" ")}" -- "\${cur}") )`,
        `      return 0`,
        `      ;;`
      )
    } else if (flag.takesDir) {
      valueCases.push(
        `    ${patterns})`,
        `      COMPREPLY=( $(compgen -d -- "\${cur}") )`,
        `      return 0`,
        `      ;;`
      )
    } else if (flag.takesPath) {
      valueCases.push(
        `    ${patterns})`,
        `      COMPREPLY=( $(compgen -f -- "\${cur}") )`,
        `      return 0`,
        `      ;;`
      )
    }
  }

  const nestedCases: Array<string> = []
  for (const sub of V02_CLI_SUBCOMMANDS) {
    if (!sub.subcommands || sub.subcommands.length === 0) continue
    const nestedNames = sub.subcommands.map((n) => n.name).join(" ")
    nestedCases.push(
      `      ${sub.name})`,
      `        if [[ \${COMP_CWORD} -eq 2 && "\${cur}" != -* ]]; then`,
      `          COMPREPLY=( $(compgen -W "${nestedNames}" -- "\${cur}") )`,
      `          return 0`,
      `        fi`,
      `        ;;`
    )
  }

  const completeLines = binNames.map(
    (bin) => `complete -F _psionic_code_completions ${bin}`
  )

  return [
    "# Psionic Code v0.2 bash shell completions",
    "# Install: eval \"$(psionic-code completion bash)\"",
    "",
    "_psionic_code_completions() {",
    '  local cur prev cmd',
    '  COMPREPLY=()',
    '  cur="${COMP_WORDS[COMP_CWORD]}"',
    '  prev="${COMP_WORDS[COMP_CWORD-1]}"',
    '  cmd="${COMP_WORDS[1]:-}"',
    "",
    '  case "${prev}" in',
    ...valueCases,
    "  esac",
    "",
    '  if [[ ${COMP_CWORD} -eq 1 && "${cur}" != -* ]]; then',
    `    COMPREPLY=( $(compgen -W "${subcmds}" -- "\${cur}") )`,
    "    return 0",
    "  fi",
    "",
    '  if [[ "${cur}" != -* ]]; then',
    '    case "${cmd}" in',
    ...nestedCases,
    "    esac",
    "  fi",
    "",
    '  if [[ "${cur}" == -* ]]; then',
    `    COMPREPLY=( $(compgen -W "${allFlags}" -- "\${cur}") )`,
    "    return 0",
    "  fi",
    "}",
    "",
    ...completeLines,
    ""
  ].join("\n")
}

function generateZshCompletion(binNames: ReadonlyArray<string>): string {
  const subcmdEntries = V02_CLI_SUBCOMMANDS.map(
    (s) => `    '${s.name}:${escapeZshDesc(s.description)}'`
  )

  const flagEntries = V02_CLI_FLAGS.flatMap((f) => {
    const desc = escapeZshDesc(f.description)
    const valueSpec = f.values
      ? `:value:(${f.values.join(" ")})`
      : f.takesDir
        ? ":dir:_directories"
        : f.takesPath
          ? ":file:_files"
          : f.takesArg
            ? ":arg:"
            : ""
    if (f.short) {
      return [
        `    '${f.short}[${desc}]${valueSpec}'`,
        `    '${f.long}[${desc}]${valueSpec}'`
      ]
    }
    return [`    '${f.long}[${desc}]${valueSpec}'`]
  })

  const nestedCases: Array<string> = []
  for (const sub of V02_CLI_SUBCOMMANDS) {
    if (!sub.subcommands || sub.subcommands.length === 0) continue
    const items = sub.subcommands
      .map((n) => `'${n.name}:${escapeZshDesc(n.description)}'`)
      .join(" ")
    nestedCases.push(
      `      ${sub.name})`,
      `        local -a sub_actions=(${items})`,
      `        _describe '${sub.name} subcommand' sub_actions`,
      `        ;;`
    )
  }

  return [
    `#compdef ${binNames.join(" ")}`,
    "# Psionic Code v0.2 zsh shell completions",
    '# Install: eval "$(psionic-code completion zsh)"',
    "",
    "_psionic_code() {",
    "  local -a commands",
    "  commands=(",
    ...subcmdEntries,
    "  )",
    "",
    "  _arguments -C \\",
    ...flagEntries.map((line) => `${line} \\`),
    "    '1:command:->cmd' \\",
    "    '*::arg:->args'",
    "",
    '  case "$state" in',
    "    cmd)",
    "      _describe 'psionic-code command' commands",
    "      ;;",
    "    args)",
    '      case "${words[1]}" in',
    ...nestedCases,
    "      esac",
    "      ;;",
    "  esac",
    "}",
    "",
    ...binNames.map((bin) => `compdef _psionic_code ${bin}`),
    ""
  ].join("\n")
}

function generateFishCompletion(binNames: ReadonlyArray<string>): string {
  const lines: Array<string> = [
    "# Psionic Code v0.2 fish shell completions",
    "# Install: psionic-code completion fish | source",
    ""
  ]

  for (const bin of binNames) {
    lines.push(`# --- ${bin} subcommands ---`)
    for (const sub of V02_CLI_SUBCOMMANDS) {
      lines.push(
        `complete -c ${bin} -n "__fish_use_subcommand" -f -a "${sub.name}" -d '${escapeSingleQuoted(sub.description)}'`
      )
      if (sub.subcommands && sub.subcommands.length > 0) {
        for (const nested of sub.subcommands) {
          lines.push(
            `complete -c ${bin} -n "__fish_seen_subcommand_from ${sub.name}" -f -a "${nested.name}" -d '${escapeSingleQuoted(nested.description)}'`
          )
        }
      }
    }

    lines.push("", `# --- ${bin} flags ---`)
    for (const flag of V02_CLI_FLAGS) {
      const longName = flag.long.replace(/^--/, "")
      const shortPart = flag.short ? ` -s ${flag.short.replace(/^-/, "")}` : ""
      const descPart = `-d '${escapeSingleQuoted(flag.description)}'`
      if (flag.values && flag.values.length > 0) {
        lines.push(
          `complete -c ${bin}${shortPart} -l ${longName} -x -a "${flag.values.join(" ")}" ${descPart}`
        )
      } else if (flag.takesDir) {
        lines.push(
          `complete -c ${bin}${shortPart} -l ${longName} -r -a "(__fish_complete_directories)" ${descPart}`
        )
      } else if (flag.takesPath) {
        lines.push(
          `complete -c ${bin}${shortPart} -l ${longName} -r -F ${descPart}`
        )
      } else if (flag.takesArg) {
        lines.push(
          `complete -c ${bin}${shortPart} -l ${longName} -r ${descPart}`
        )
      } else {
        lines.push(`complete -c ${bin}${shortPart} -l ${longName} ${descPart}`)
      }
    }
    lines.push("")
  }

  return lines.join("\n")
}

/**
 * Generate a complete, ready-to-eval shell completion script for `bash`, `zsh`, or `fish`.
 */
export function generateShellCompletion(
  shell: CompletionShell,
  options: GenerateShellCompletionOptions = {}
): string {
  const binNames =
    options.binNames && options.binNames.length > 0
      ? options.binNames
      : ["psionic-code", "psi"]

  switch (shell) {
    case "bash":
      return generateBashCompletion(binNames)
    case "zsh":
      return generateZshCompletion(binNames)
    case "fish":
      return generateFishCompletion(binNames)
  }
}

export function formatCompletionCliHelp(): string {
  return [
    "Usage: psionic-code completion <bash|zsh|fish> [--output PATH] [--bin NAME]",
    "",
    "Generate shell completion scripts for Psionic Code v0.2.",
    "",
    "Examples:",
    '  eval "$(psionic-code completion bash)"',
    '  eval "$(psionic-code completion zsh)"',
    "  psionic-code completion fish | source",
    "  psionic-code completion zsh --output ~/.zsh/completions/_psionic-code",
    "",
    "Options:",
    "  -o, --output PATH  Write the generated completion script to PATH instead of stdout",
    "  --bin NAME         Override binary command name (default: psionic-code, psi)",
    "  -h, --help         Show this help text"
  ].join("\n")
}

export interface RunCompletionCliOptions {
  readonly cwd?: string | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

/**
 * Execute `psionic-code completion <bash|zsh|fish> [--output PATH] [--bin NAME]`.
 * Returns process exit code (`0` on success, `2` on usage error).
 */
export async function runCompletionCli(
  args: ReadonlyArray<string>,
  options: RunCompletionCliOptions = {}
): Promise<number> {
  const writeStdout = options.writeStdout ?? ((chunk: string) => process.stdout.write(chunk))
  const writeStderr = options.writeStderr ?? ((chunk: string) => process.stderr.write(chunk))

  let shellRaw: string | undefined
  let outputPath: string | undefined
  const binNames: Array<string> = []

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!
    if (token === "-h" || token === "--help") {
      writeStdout(`${formatCompletionCliHelp()}\n`)
      return 0
    }
    if (token === "-o" || token === "--output") {
      const next = args[i + 1]
      if (!next) {
        writeStderr("Error: --output requires a file path.\n")
        return 2
      }
      outputPath = next
      i += 1
      continue
    }
    if (token.startsWith("--output=")) {
      outputPath = token.slice("--output=".length)
      continue
    }
    if (token === "--bin") {
      const next = args[i + 1]
      if (!next) {
        writeStderr("Error: --bin requires a command name.\n")
        return 2
      }
      binNames.push(next)
      i += 1
      continue
    }
    if (token.startsWith("--bin=")) {
      binNames.push(token.slice("--bin=".length))
      continue
    }
    if (token.startsWith("-")) {
      writeStderr(`Unknown completion option: ${token}\n${formatCompletionCliHelp()}\n`)
      return 2
    }
    if (!shellRaw) {
      shellRaw = token.trim().toLowerCase()
    } else {
      writeStderr(`Unexpected extra argument: ${token}\n${formatCompletionCliHelp()}\n`)
      return 2
    }
  }

  if (!shellRaw) {
    writeStderr(`Missing shell argument (expected bash, zsh, or fish).\n${formatCompletionCliHelp()}\n`)
    return 2
  }

  if (!isCompletionShell(shellRaw)) {
    writeStderr(
      `Unsupported shell "${shellRaw}". Supported shells: ${SUPPORTED_COMPLETION_SHELLS.join(", ")}.\n`
    )
    return 2
  }

  const script = generateShellCompletion(shellRaw, {
    binNames: binNames.length > 0 ? binNames : undefined
  })

  if (outputPath) {
    const resolved = path.isAbsolute(outputPath)
      ? outputPath
      : path.resolve(options.cwd ?? process.cwd(), outputPath)
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    fs.writeFileSync(resolved, script, "utf8")
    writeStdout(`Wrote ${shellRaw} completions to ${resolved}\n`)
    return 0
  }

  writeStdout(script)
  return 0
}
