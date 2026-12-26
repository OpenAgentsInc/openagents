/**
 * Unified `coalesce` Command Router (`#15088`).
 *
 * Adheres to `DESIGN-BIBLE.md` D5: top-level CLI help is strictly one line per command
 * with zero ALL-CAPS UI headers.
 */
import { createCliSession, type CliWritableStream } from "./agentMode.ts"
import { runDevCommand, runInternalServe, runInternalWorker } from "./dev.ts"
import { runDocsCommand } from "./docsCmd.ts"
import { runOtaSignCommand } from "./otaSign.ts"
import {
  runBridgeCheckCommand,
  runBuildCommand,
  runInspectCommand,
  runMigrateCommand
} from "./runner.ts"
import { runNewCommand } from "./scaffold.ts"

export const COALESCE_CLI_VERSION = "0.1.0" as const

export const TOP_LEVEL_HELP = [
  `coalesce ${COALESCE_CLI_VERSION} — Full-stack Effect, Coax, and Psionic CLI`,
  "",
  "Usage: coalesce <command> [options]",
  "",
  "Commands:",
  "  new <name>       Scaffold a new Coalesce application",
  "  dev              Run server, worker, Vite, and shader watch",
  "  build            Build client assets and verify server boundary",
  "  migrate          Apply pending forward-only database migrations",
  "  migrate:fresh    Drop tables and re-run forward-only migrations",
  "  schema:dump      Dump applied database schema to SQL",
  "  route:list       List registered HTTP routes and middleware",
  "  workflow:list    List registered durable 5-table workflows",
  "  event:list       List registered events and listeners",
  "  bridge:check     Verify 49 host RPCs and CSHM binary contract",
  "  ota:sign         Sign and verify a PMU1 Ed25519 OTA manifest",
  "  docs [topic]     Resolve offline Coalesce or UI documentation"
].join("\n")

export interface RunCliOptions {
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly stdout?: CliWritableStream | undefined
  readonly stderr?: CliWritableStream | undefined
  readonly stdin?: NodeJS.ReadableStream | undefined
  readonly stdinIsTTY?: boolean | undefined
  readonly stdoutIsTTY?: boolean | undefined
  readonly logDir?: string | undefined
}

export async function runCli(
  argv: ReadonlyArray<string>,
  options: RunCliOptions = {}
): Promise<number> {
  const cwd = options.cwd ?? process.cwd()
  const env = options.env ?? process.env
  const stdout = options.stdout ?? process.stdout
  const stderr = options.stderr ?? process.stderr

  const firstArg = argv[0]

  // Internal child-process entrypoints used by `coalesce dev`
  if (firstArg === "__internal:serve") {
    return runInternalServe({ argv: argv.slice(1), cwd, env })
  }
  if (firstArg === "__internal:worker") {
    return runInternalWorker({ cwd, env })
  }

  if (firstArg === "--version" || firstArg === "-v" || firstArg === "version") {
    const session = createCliSession({
      command: "version",
      argv,
      env,
      stdout,
      stderr,
      stdinIsTTY: options.stdinIsTTY,
      stdoutIsTTY: options.stdoutIsTTY,
      logDir: options.logDir
    })
    if (session.jsonOutput && argv.includes("--json")) {
      session.emitSuccess({ version: COALESCE_CLI_VERSION })
    } else {
      stdout.write(`${COALESCE_CLI_VERSION}\n`)
    }
    return 0
  }

  if (
    firstArg === undefined ||
    firstArg === "--help" ||
    firstArg === "-h" ||
    firstArg === "help"
  ) {
    const session = createCliSession({
      command: "help",
      argv,
      env,
      stdout,
      stderr,
      stdinIsTTY: options.stdinIsTTY,
      stdoutIsTTY: options.stdoutIsTTY,
      logDir: options.logDir
    })
    if (session.jsonOutput && argv.includes("--json")) {
      session.emitSuccess({
        version: COALESCE_CLI_VERSION,
        commands: [
          "new",
          "dev",
          "build",
          "migrate",
          "migrate:fresh",
          "schema:dump",
          "route:list",
          "workflow:list",
          "event:list",
          "bridge:check",
          "ota:sign",
          "docs"
        ]
      })
    } else {
      stdout.write(`${TOP_LEVEL_HELP}\n`)
    }
    return 0
  }

  const command = firstArg
  const restArgs = argv.slice(1)
  const session = createCliSession({
    command,
    argv,
    env,
    stdout,
    stderr,
    stdinIsTTY: options.stdinIsTTY,
    stdoutIsTTY: options.stdoutIsTTY,
    logDir: options.logDir
  })

  switch (command) {
    case "new":
      return runNewCommand({
        argv: restArgs,
        cwd,
        env,
        session,
        stdin: options.stdin
      })
    case "dev":
      return runDevCommand({
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "build":
      return runBuildCommand({
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "migrate":
    case "migrate:fresh":
    case "schema:dump":
      return runMigrateCommand({
        mode: command,
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "route:list":
    case "workflow:list":
    case "event:list":
      return runInspectCommand({
        kind: command,
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "bridge:check":
      return runBridgeCheckCommand({
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "ota:sign":
      return runOtaSignCommand({
        argv: restArgs,
        cwd,
        env,
        session
      })
    case "docs":
      return runDocsCommand({
        argv: restArgs,
        cwd,
        env,
        session
      })
    default: {
      session.emitError(new Error(`Unknown command "${command}". Run "coalesce --help".`))
      return 1
    }
  }
}
