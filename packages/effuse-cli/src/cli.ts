/**
 * Standalone `effuse` Command Router.
 *
 * Adheres to `DESIGN-BIBLE.md` D5: top-level CLI help is strictly one line per command
 * with zero ALL-CAPS UI headers.
 */
import { createCliSession, type CliWritableStream } from "./agentMode.ts"
import { runDevCommand, runInternalServe, runInternalWorker } from "./dev.ts"
import { runDocsCommand } from "./docsCmd.ts"
import { runEffuseAppCommand } from "./runner.ts"
import { runNewCommand } from "./scaffold.ts"

export const EFFUSE_CLI_VERSION = "0.1.0" as const

export const TOP_LEVEL_HELP = [
  `effuse ${EFFUSE_CLI_VERSION} — Pure-Effect 4.2.0 full-stack web framework CLI`,
  "",
  "Usage: effuse <command> [options]",
  "",
  "Commands:",
  "  new <name>       Scaffold a new Effuse application",
  "  dev              Run server, worker, and Vite dev processes",
  "  build            Typecheck project and verify client/server boundary",
  "  migrate          Apply pending forward-only database migrations",
  "  migrate:fresh    Drop tables and re-run forward-only migrations",
  "  schema:dump      Dump applied database schema to SQL",
  "  route:list       List registered HTTP routes and middleware",
  "  workflow:list    List registered durable 5-table workflows",
  "  event:list       List registered events and listeners",
  "  docs [guide]     Resolve or print offline Effuse documentation"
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

  // Internal child-process entrypoints used by `effuse dev`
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
      session.emitSuccess({ version: EFFUSE_CLI_VERSION })
    } else {
      stdout.write(`${EFFUSE_CLI_VERSION}\n`)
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
        version: EFFUSE_CLI_VERSION,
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
    case "migrate":
    case "migrate:fresh":
    case "schema:dump":
    case "route:list":
    case "workflow:list":
    case "event:list":
      return runEffuseAppCommand({
        command,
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
      session.emitError(new Error(`Unknown command "${command}". Run "effuse --help".`))
      return 1
    }
  }
}
