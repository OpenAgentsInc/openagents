#!/usr/bin/env node
/**
 * Layer 8 — Cold-start CLI entrypoint for Psionic Code.
 *
 * Fast-paths (`--version`, `--help`) deliberately avoid importing heavy engine or TUI modules
 * so startup latency stays near zero.
 */
import { pathToFileURL } from "node:url"
import { PSIONIC_CODE_BIN, PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "./version.ts"

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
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
    "",
    "Options:",
    "  -v, --version      Print version and exit (zero-heavy-import fast path)",
    "  -h, --help         Print this help message and exit",
    "  -p, --print TEXT   Run a non-interactive headless prompt (Phase 2/5)",
    "",
    "Docs:",
    "  apps/psionic-code/docs/README.md"
  ].join("\n")
}

export function runCli(argv: ReadonlyArray<string>): CliResult {
  const args = argv[0] === "--" ? argv.slice(1) : argv
  const first = args[0]

  if (first === "--version" || first === "-v" || first === "-V") {
    return { exitCode: 0, stdout: `${formatVersion()}\n`, stderr: "" }
  }

  if (first === "--help" || first === "-h") {
    return { exitCode: 0, stdout: `${formatHelp()}\n`, stderr: "" }
  }

  if (first === "-p" || first === "--print") {
    return {
      exitCode: 2,
      stdout: "",
      stderr:
        `${PSIONIC_CODE_NAME} headless print mode is scheduled for Phase 2/5. ` +
        `See apps/psionic-code/docs/04-build-roadmap.md.\n`
    }
  }

  return {
    exitCode: 2,
    stdout: "",
    stderr:
      `${PSIONIC_CODE_NAME} interactive TUI REPL is scheduled for Phase 4. ` +
      `Run '${PSIONIC_CODE_BIN} --help' or see apps/psionic-code/docs/04-build-roadmap.md.\n`
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectExecution) {
  const result = runCli(process.argv.slice(2))
  if (result.stdout.length > 0) process.stdout.write(result.stdout)
  if (result.stderr.length > 0) process.stderr.write(result.stderr)
  process.exitCode = result.exitCode
}
