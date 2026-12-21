/**
 * Layer 3 — Shell completion script generator CLI (`psionic-code completion bash|zsh|fish`).
 *
 * Generated directly from the declarative `Commands` / `HelpDoc` specification in
 * `src/cli/commands.ts` & `src/cliArgs.ts` so subcommands, nested actions, flags,
 * allowed option values (e.g. `--effort`), and CLI version stay in lockstep with `--help`.
 */
import fs from "node:fs"
import path from "node:path"
import * as Option from "effect/Option"
import type * as HelpDoc from "effect/cli/HelpDoc"
import {
  CLI_EFFORT_VALUES,
  CLI_EXPORT_FORMAT_VALUES,
  CLI_INPUT_FORMAT_VALUES,
  CLI_MODE_VALUES,
  CLI_OUTPUT_FORMAT_VALUES,
  CLI_PERMISSION_MODE_VALUES,
  CLI_SANDBOX_NET_VALUES,
  CLI_SETTING_SOURCE_VALUES,
  CLI_SUBAGENT_EFFORT_VALUES,
  CLI_THEME_VALUES
} from "../cli/commands.ts"
import { getCommandHelpDoc } from "../cliArgs.ts"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"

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

interface FlagCompletionHint {
  readonly values?: ReadonlyArray<string> | undefined
  readonly takesPath?: boolean | undefined
  readonly takesDir?: boolean | undefined
}

const FLAG_COMPLETION_HINTS: Readonly<Record<string, FlagCompletionHint>> = {
  mode: { values: CLI_MODE_VALUES },
  effort: { values: CLI_EFFORT_VALUES },
  "subagent-effort": { values: CLI_SUBAGENT_EFFORT_VALUES },
  theme: { values: CLI_THEME_VALUES },
  "setting-sources": { values: CLI_SETTING_SOURCE_VALUES },
  "sandbox-net": { values: CLI_SANDBOX_NET_VALUES },
  "permission-mode": { values: CLI_PERMISSION_MODE_VALUES },
  perm: { values: CLI_PERMISSION_MODE_VALUES },
  "output-format": { values: CLI_OUTPUT_FORMAT_VALUES },
  "input-format": { values: CLI_INPUT_FORMAT_VALUES },
  format: { values: CLI_EXPORT_FORMAT_VALUES },
  policy: { takesPath: true },
  "mcp-config": { takesPath: true },
  "add-dir": { takesDir: true },
  settings: { takesPath: true },
  "system-prompt-file": { takesPath: true },
  "append-system-prompt-file": { takesPath: true },
  "json-schema": { takesPath: true },
  cwd: { takesDir: true },
  output: { takesPath: true },
  upgrade: { takesPath: true },
  traces: { takesPath: true },
  "daemon-dir": { takesDir: true },
  "debug-file": { takesPath: true },
  ...(typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    ? { provider: { values: ["authkit", "google", "apple"] } }
    : {})
}

function buildCompletionSpecsFromHelp(): {
  readonly subcommands: ReadonlyArray<CompletionSubcommandSpec>
  readonly flags: ReadonlyArray<CompletionFlagSpec>
} {
  const rootDoc = getCommandHelpDoc([])
  if (!rootDoc) return { subcommands: [], flags: [] }

  const subcommands: Array<CompletionSubcommandSpec> = []
  const seenSubs = new Set<string>()
  const extraSubFlags: Array<HelpDoc.FlagDoc> = []

  for (const group of rootDoc.subcommands ?? []) {
    for (const sub of group.commands) {
      if (seenSubs.has(sub.name)) continue
      seenSubs.add(sub.name)
      const childDoc = getCommandHelpDoc([sub.name])
      const nested: Array<CompletionSubcommandSpec> = []
      const seenNested = new Set<string>()
      for (const childGroup of childDoc?.subcommands ?? []) {
        for (const item of childGroup.commands) {
          if (seenNested.has(item.name)) continue
          seenNested.add(item.name)
          nested.push({ name: item.name, description: item.description })
        }
      }
      if (childDoc?.flags) {
        extraSubFlags.push(...childDoc.flags)
      }
      subcommands.push({
        name: sub.name,
        description: sub.description,
        ...(nested.length > 0 ? { subcommands: nested } : {})
      })
    }
  }

  const flags: Array<CompletionFlagSpec> = []
  const seenFlags = new Set<string>()

  const pushFlagDoc = (flagDoc: HelpDoc.FlagDoc): void => {
    const longName = `--${flagDoc.name}`
    if (seenFlags.has(longName)) return
    seenFlags.add(longName)

    const desc = Option.getOrUndefined(flagDoc.description) ?? ""
    const shortAlias = flagDoc.aliases.find((a) => /^-[^-]$/.test(a))
    const longAliases = flagDoc.aliases.filter((a) => a.startsWith("--"))
    const hint = FLAG_COMPLETION_HINTS[flagDoc.name]
    const takesArg =
      flagDoc.type !== "boolean" && !hint?.values && !hint?.takesPath && !hint?.takesDir

    flags.push({
      long: longName,
      ...(shortAlias ? { short: shortAlias } : {}),
      description: desc,
      ...(hint?.values ? { values: hint.values } : {}),
      ...(hint?.takesPath ? { takesPath: true } : {}),
      ...(hint?.takesDir ? { takesDir: true } : {}),
      ...(takesArg ? { takesArg: true } : {})
    })

    for (const alias of longAliases) {
      if (seenFlags.has(alias)) continue
      seenFlags.add(alias)
      const aliasHint = FLAG_COMPLETION_HINTS[alias.slice(2)] ?? hint
      const aliasTakesArg =
        flagDoc.type !== "boolean" &&
        !aliasHint?.values &&
        !aliasHint?.takesPath &&
        !aliasHint?.takesDir
      flags.push({
        long: alias,
        description: desc || `Alias for ${longName}`,
        ...(aliasHint?.values ? { values: aliasHint.values } : {}),
        ...(aliasHint?.takesPath ? { takesPath: true } : {}),
        ...(aliasHint?.takesDir ? { takesDir: true } : {}),
        ...(aliasTakesArg ? { takesArg: true } : {})
      })
    }
  }

  for (const f of rootDoc.flags) pushFlagDoc(f)
  for (const f of rootDoc.globalFlags ?? []) pushFlagDoc(f)
  for (const f of extraSubFlags) pushFlagDoc(f)

  return { subcommands, flags }
}

const DERIVED_COMPLETION_SPECS = buildCompletionSpecsFromHelp()

/**
 * Canonical CLI subcommands derived from the declarative `Commands` tree (`--help` source of truth).
 */
export const CLI_COMPLETION_SUBCOMMANDS: ReadonlyArray<CompletionSubcommandSpec> =
  DERIVED_COMPLETION_SPECS.subcommands

/**
 * Canonical CLI flags derived from the declarative `Commands` tree (`--help` source of truth).
 */
export const CLI_COMPLETION_FLAGS: ReadonlyArray<CompletionFlagSpec> =
  DERIVED_COMPLETION_SPECS.flags

/** Backwards-compatible aliases kept for existing purity & unit tests. */
export const V02_CLI_SUBCOMMANDS = CLI_COMPLETION_SUBCOMMANDS
export const V02_CLI_FLAGS = CLI_COMPLETION_FLAGS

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
  const subcmds = CLI_COMPLETION_SUBCOMMANDS.map((s) => s.name).join(" ")
  const allFlags = CLI_COMPLETION_FLAGS.flatMap((f) => (f.short ? [f.short, f.long] : [f.long])).join(" ")

  const valueCases: Array<string> = []
  for (const flag of CLI_COMPLETION_FLAGS) {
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
  for (const sub of CLI_COMPLETION_SUBCOMMANDS) {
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
    `# ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION} bash shell completions`,
    `# Install: eval "$(${PSIONIC_CODE_BIN} completion bash)"`,
    "",
    "_psionic_code_completions() {",
    "  local cur prev cmd",
    "  COMPREPLY=()",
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
  const subcmdEntries = CLI_COMPLETION_SUBCOMMANDS.map(
    (s) => `    '${s.name}:${escapeZshDesc(s.description)}'`
  )

  const flagEntries = CLI_COMPLETION_FLAGS.flatMap((f) => {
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
  for (const sub of CLI_COMPLETION_SUBCOMMANDS) {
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
    `# ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION} zsh shell completions`,
    `# Install: eval "$(${PSIONIC_CODE_BIN} completion zsh)"`,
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
    `# ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION} fish shell completions`,
    `# Install: ${PSIONIC_CODE_BIN} completion fish | source`,
    ""
  ]

  for (const bin of binNames) {
    lines.push(`# --- ${bin} subcommands ---`)
    for (const sub of CLI_COMPLETION_SUBCOMMANDS) {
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
    for (const flag of CLI_COMPLETION_FLAGS) {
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
      : [PSIONIC_CODE_BIN, "psi"]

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
    `Usage: ${PSIONIC_CODE_BIN} completion <bash|zsh|fish> [--output PATH] [--bin NAME]`,
    "",
    `Generate shell completion scripts for ${PSIONIC_CODE_NAME} v${PSIONIC_CODE_VERSION}.`,
    "",
    "Examples:",
    `  eval "$(${PSIONIC_CODE_BIN} completion bash)"`,
    `  eval "$(${PSIONIC_CODE_BIN} completion zsh)"`,
    `  ${PSIONIC_CODE_BIN} completion fish | source`,
    `  ${PSIONIC_CODE_BIN} completion zsh --output ~/.zsh/completions/_${PSIONIC_CODE_BIN}`,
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
