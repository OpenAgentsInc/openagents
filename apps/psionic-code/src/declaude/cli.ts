/**
 * Phase DC-1 Declaude Initiative — Pure-Effect CLI command dispatcher for
 * `psi declaude audit` and `psi declaude migrate`.
 */
import * as Effect from "effect/Effect"
import { auditClaudeRepo } from "./audit.ts"
import { formatDeclaudeAuditTable, formatDeclaudeMigrateSummary } from "./format.ts"
import { migrateClaudeRepo } from "./migrate.ts"

export const DECLAUDE_CLI_USAGE = [
  "Usage: psionic-code declaude <audit|migrate> [dir] [options]",
  "",
  "Subcommands:",
  "  audit [dir] [--json] [--strict]                        Scan a Claude Code repo and print readiness report",
  "  migrate [dir] [--dry-run] [--apply] [--json] [--force] Generate side-by-side AGENTS.md & .psionic config"
].join("\n")

export interface DeclaudeCliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface RunDeclaudeCliOptions {
  readonly cwd?: string | undefined
  readonly json?: boolean | undefined
  readonly force?: boolean | undefined
  readonly homeDir?: string | undefined
}

export const runDeclaudeCliEffect = Effect.fn("Declaude.runCli")(function* (
  args: ReadonlyArray<string>,
  options: RunDeclaudeCliOptions = {}
): Effect.fn.Return<DeclaudeCliResult> {
  const tokens = args.filter((a) => a.length > 0)
  const rawSub = tokens[0]?.trim().toLowerCase() ?? "audit"

  if (rawSub === "help" || rawSub === "--help" || rawSub === "-h") {
    return { exitCode: 0, stdout: `${DECLAUDE_CLI_USAGE}\n`, stderr: "" }
  }

  const sub = rawSub === "audit" || rawSub === "migrate" ? rawSub : undefined
  if (!sub) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `Unknown declaude subcommand '${tokens[0]}'.\n\n${DECLAUDE_CLI_USAGE}\n`
    }
  }

  const rest = tokens.slice(1)
  let dirArg: string | undefined
  let json = options.json === true
  let strict = false
  let dryRun = false
  let apply = false
  let force = options.force === true

  for (const tok of rest) {
    if (tok === "--help" || tok === "-h") {
      return { exitCode: 0, stdout: `${DECLAUDE_CLI_USAGE}\n`, stderr: "" }
    }
    if (tok === "--json") {
      json = true
      continue
    }
    if (tok === "--strict") {
      strict = true
      continue
    }
    if (tok === "--dry-run") {
      dryRun = true
      continue
    }
    if (tok === "--apply") {
      apply = true
      continue
    }
    if (tok === "--force") {
      force = true
      continue
    }
    if (tok.startsWith("-")) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Unknown flag for 'declaude ${sub}': ${tok}\n\n${DECLAUDE_CLI_USAGE}\n`
      }
    }
    if (dirArg === undefined) {
      dirArg = tok
    } else {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Unexpected extra positional argument '${tok}'.\n\n${DECLAUDE_CLI_USAGE}\n`
      }
    }
  }

  const targetDir = dirArg ?? options.cwd ?? process.cwd()

  if (sub === "audit") {
    const res = yield* auditClaudeRepo(targetDir, { homeDir: options.homeDir }).pipe(
      Effect.match({
        onFailure: (err): DeclaudeCliResult => ({
          exitCode: 1,
          stdout: "",
          stderr: `declaude audit failed: ${err.reason}\n`
        }),
        onSuccess: (report): DeclaudeCliResult => {
          const out = json
            ? `${JSON.stringify(report, null, 2)}\n`
            : `${formatDeclaudeAuditTable(report)}\n`
          const exitCode = strict && report.summary.manualReview > 0 ? 1 : 0
          return { exitCode, stdout: out, stderr: "" }
        }
      })
    )
    return res
  }

  const res = yield* migrateClaudeRepo(targetDir, {
    apply,
    dryRun,
    force,
    homeDir: options.homeDir
  }).pipe(
    Effect.match({
      onFailure: (err): DeclaudeCliResult => ({
        exitCode: 1,
        stdout: "",
        stderr: `declaude migrate failed: ${err.reason}\n`
      }),
      onSuccess: (report): DeclaudeCliResult => {
        const out = json
          ? `${JSON.stringify(report, null, 2)}\n`
          : `${formatDeclaudeMigrateSummary(report)}\n`
        return { exitCode: 0, stdout: out, stderr: "" }
      }
    })
  )
  return res
})
