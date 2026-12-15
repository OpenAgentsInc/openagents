#!/usr/bin/env bun
/**
 * Layer 8 — Cold-start CLI entrypoint for Psionic Code.
 *
 * Fast-paths (`--version`, `--help`) deliberately avoid importing heavy engine or OpenTUI
 * modules so startup latency stays near zero.
 */
import { pathToFileURL } from "node:url"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "./version.ts"

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface ParsedCliArgs {
  readonly mode: "version" | "help" | "print" | "tui" | "error"
  readonly prompt?: string | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly fullscreen: boolean
  readonly json: boolean
  readonly error?: string | undefined
}

export function formatVersion(): string {
  return `${PSIONIC_CODE_VERSION} (${PSIONIC_CODE_NAME})`
}

export function formatHelp(): string {
  return [
    `${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`,
    "",
    "Usage:",
    `  ${PSIONIC_CODE_BIN} [options]`,
    `  ${PSIONIC_CODE_BIN} -p "your prompt" [--json]`,
    "",
    "Options:",
    "  -v, --version           Print version and exit (zero-heavy-import fast path)",
    "  -h, --help              Print this help message and exit",
    "  -p, --print TEXT        Run a non-interactive streaming prompt to stdout",
    "  --json                  Emit NDJSON events in -p headless mode",
    "  --fullscreen            Launch @opentui/core in alternate-screen fullscreen mode",
    "  -m, --model MODEL       Override active model ID",
    "  --base-url URL          OpenAI-compatible / Psionic base URL (e.g. http://127.0.0.1:11434/v1)",
    "  --system TEXT           Override system prompt",
    "",
    "Environment:",
    "  PSIONIC_BASE_URL        Explicit Psionic / OpenAI-compatible server URL",
    "  PSIONIC_MODEL           Default model ID override",
    "  ANTHROPIC_API_KEY       Use Anthropic /v1/messages streaming",
    "  OPENAI_API_KEY          Use OpenAI /v1/chat/completions streaming",
    "  (Auto-probes local servers on 127.0.0.1:8090, 8091, 8081, 11434, 1234 if unset)",
    "",
    "Docs:",
    "  apps/psionic-code/docs/README.md"
  ].join("\n")
}

export function parseCliArgs(argv: ReadonlyArray<string>): ParsedCliArgs {
  const args = argv[0] === "--" ? argv.slice(1) : argv
  let prompt: string | undefined
  let model: string | undefined
  let baseUrl: string | undefined
  let systemPrompt: string | undefined
  let fullscreen = false
  let json = false
  let printRequested = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === undefined) continue

    if (arg === "--version" || arg === "-v" || arg === "-V") {
      return { mode: "version", fullscreen: false, json: false }
    }
    if (arg === "--help" || arg === "-h") {
      return { mode: "help", fullscreen: false, json: false }
    }
    if (arg === "--fullscreen") {
      fullscreen = true
      continue
    }
    if (arg === "--json") {
      json = true
      continue
    }
    if (arg === "-p" || arg === "--print") {
      printRequested = true
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith("-")) {
        prompt = next
        i += 1
      }
      continue
    }
    if (arg === "-m" || arg === "--model") {
      const next = args[i + 1]
      if (!next) {
        return { mode: "error", fullscreen, json, error: `Missing value for ${arg}` }
      }
      model = next
      i += 1
      continue
    }
    if (arg === "--base-url") {
      const next = args[i + 1]
      if (!next) {
        return { mode: "error", fullscreen, json, error: "Missing value for --base-url" }
      }
      baseUrl = next
      i += 1
      continue
    }
    if (arg === "--system") {
      const next = args[i + 1]
      if (!next) {
        return { mode: "error", fullscreen, json, error: "Missing value for --system" }
      }
      systemPrompt = next
      i += 1
      continue
    }
    if (arg.startsWith("-")) {
      return { mode: "error", fullscreen, json, error: `Unknown option: ${arg}` }
    }
    prompt = prompt ? `${prompt} ${arg}` : arg
  }

  if (printRequested) {
    if (!prompt || prompt.trim().length === 0) {
      return {
        mode: "error",
        fullscreen,
        json,
        error: 'Missing prompt text for -p/--print. Example: psionic-code -p "hello"'
      }
    }
    return { mode: "print", prompt, model, baseUrl, systemPrompt, fullscreen, json }
  }

  return { mode: "tui", prompt, model, baseUrl, systemPrompt, fullscreen, json }
}

/**
 * Synchronous fast-path evaluator for `--version`, `--help`, and argument validation.
 */
export function runCli(argv: ReadonlyArray<string>): CliResult {
  const parsed = parseCliArgs(argv)
  if (parsed.mode === "version") {
    return { exitCode: 0, stdout: `${formatVersion()}\n`, stderr: "" }
  }
  if (parsed.mode === "help") {
    return { exitCode: 0, stdout: `${formatHelp()}\n`, stderr: "" }
  }
  if (parsed.mode === "error") {
    return { exitCode: 2, stdout: "", stderr: `${parsed.error ?? "Invalid arguments"}\n` }
  }
  return { exitCode: 0, stdout: "", stderr: "" }
}

function isOpenTuiRuntimeSupported(): boolean {
  if ("Bun" in globalThis) return true
  const parts = process.versions.node.split(".").map((n) => Number.parseInt(n, 10))
  const major = parts[0] ?? 0
  const minor = parts[1] ?? 0
  return major > 26 || (major === 26 && minor >= 4)
}

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const parsed = parseCliArgs(argv)
  if (parsed.mode === "version") {
    process.stdout.write(`${formatVersion()}\n`)
    return 0
  }
  if (parsed.mode === "help") {
    process.stdout.write(`${formatHelp()}\n`)
    return 0
  }
  if (parsed.mode === "error") {
    process.stderr.write(`${parsed.error ?? "Invalid arguments"}\n`)
    return 2
  }
  if (parsed.mode === "print") {
    const { runHeadlessPrompt } = await import("./modes/headless.ts")
    return runHeadlessPrompt({
      prompt: parsed.prompt ?? "",
      baseUrl: parsed.baseUrl,
      model: parsed.model,
      systemPrompt: parsed.systemPrompt,
      json: parsed.json
    })
  }

  if (!isOpenTuiRuntimeSupported()) {
    process.stderr.write(
      `@opentui/core native FFI requires Bun >=1.3.14 or Node >=26.4.0 (detected Node ${process.versions.node}).\n` +
        `Run the interactive TUI with: pnpm --dir apps/psionic-code dev   (or: bun apps/psionic-code/src/cli.ts)\n` +
        `Headless chat works on Node 24 directly: node --experimental-strip-types apps/psionic-code/src/cli.ts -p "hello"\n`
    )
    return 2
  }

  const { launchChatTui } = await import("./tui/chatApp.ts")
  await launchChatTui({
    baseUrl: parsed.baseUrl,
    model: parsed.model,
    systemPrompt: parsed.systemPrompt,
    fullscreen: parsed.fullscreen
  })
  return 0
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectExecution) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
