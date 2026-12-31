/**
 * Offline Coalesce, Effuse & UI Documentation Resolver (`coalesce docs [--effuse | --ui] [topic]`).
 *
 * Delegates offline Markdown directory discovery and single-line JSON / human rendering
 * directly to `@openagentsinc/server-core-cli`.
 */
import {
  type CliSession,
  type ResolvedOfflineDocsDir,
  resolveOfflineDocsDir,
  runDocsCommand as runEffuseDocsCommand
} from "./internal/index.ts"

export type { ResolvedOfflineDocsDir }

export interface ResolveCoalesceDocsOptions {
  readonly ui?: boolean | undefined
  readonly effuse?: boolean | undefined
  readonly cwd?: string | undefined
  readonly root?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export type ResolveOfflineDocsOptions = ResolveCoalesceDocsOptions

export function resolveCoalesceDocsDir(
  options: ResolveCoalesceDocsOptions = {}
): ResolvedOfflineDocsDir {
  const pkgName = options.ui
    ? "@openagentsinc/ui"
    : options.effuse
      ? "@openagentsinc/server-core"
      : "@openagentsinc/coalesce"
  const envVarName = options.ui
    ? "UI_DOCS_ROOT"
    : options.effuse
      ? "EFFUSE_DOCS_ROOT"
      : "COALESCE_DOCS_ROOT"
  return resolveOfflineDocsDir({
    packageName: pkgName,
    envVarName,
    cwd: options.cwd,
    root: options.root,
    env: options.env
  })
}

export interface DocsCommandParsed {
  readonly topic: string | null
  readonly ui: boolean
  readonly effuse: boolean
  readonly pathOnly: boolean
  readonly list: boolean
  readonly root?: string | undefined
  readonly forwardedArgv: ReadonlyArray<string>
}

export function parseDocsArgs(argv: ReadonlyArray<string>): DocsCommandParsed {
  let topic: string | null = null
  let ui = false
  let effuse = false
  let pathOnly = false
  let list = false
  let root: string | undefined
  const forwardedArgv: Array<string> = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--ui") {
      ui = true
    } else if (arg === "--effuse") {
      effuse = true
    } else if (arg === "--path") {
      pathOnly = true
      forwardedArgv.push(arg)
    } else if (arg === "--list") {
      list = true
      forwardedArgv.push(arg)
    } else if (arg === "--root") {
      const next = argv[++i]
      if (!next) throw new Error("Missing directory argument after --root.")
      root = next
      forwardedArgv.push("--root", next)
    } else if (
      arg === "--json" ||
      arg === "--agent" ||
      arg === "--no-json" ||
      arg === "--human"
    ) {
      forwardedArgv.push(arg)
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown docs flag: ${arg}`)
    } else if (topic === null) {
      topic = arg
      forwardedArgv.push(arg)
    } else {
      throw new Error(`Unexpected extra positional argument: ${arg}`)
    }
  }

  if (ui && effuse) {
    throw new Error("Cannot combine --ui and --effuse in the same docs command.")
  }

  return {
    topic,
    ui,
    effuse,
    pathOnly,
    list,
    forwardedArgv,
    ...(root !== undefined ? { root } : {})
  }
}

export function runDocsCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): number {
  const { argv, cwd, env, session } = params
  try {
    const parsed = parseDocsArgs(argv)
    const packageName = parsed.ui
      ? "@openagentsinc/ui"
      : parsed.effuse
        ? "@openagentsinc/server-core"
        : "@openagentsinc/coalesce"
    const envVarName = parsed.ui
      ? "UI_DOCS_ROOT"
      : parsed.effuse
        ? "EFFUSE_DOCS_ROOT"
        : "COALESCE_DOCS_ROOT"

    return runEffuseDocsCommand({
      argv: parsed.forwardedArgv,
      cwd,
      env,
      session,
      packageName,
      envVarName
    })
  } catch (err) {
    session.emitError(err)
    return 1
  }
}
