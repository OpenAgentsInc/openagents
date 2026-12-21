/**
 * Stage 3 (`PLG-03`, `#14930`) — `psi cap` Capability CLI Controller & Child-Shell Shim Bridge.
 *
 * Projects admitted Tier-1/Tier-2 capabilities from a single Effect `Schema` (`opaqueHandles.ts`)
 * identically to:
 *   1. `tools.<namespace>.<fn>(args)` inside `modWorker` / `execute_batch`, and
 *   2. `psi cap <namespace> <fn> [--json '<args>']` inside sandboxed child `bash` shells via
 *      `PluginCliShimBroker`'s staged `psi` binary (`SPEC.md` §2.4).
 *
 * Strictly obeys `local-psionic` purity (`SPEC.md` §1.3) and Coax `wire-check` (`SPEC.md` §1.5):
 *   - Zero `FORBIDDEN_BUNDLE_STRINGS`
 *   - Zero `FORBIDDEN_HELP_TOKENS`
 *   - Zero inline `*.vN` wire schema literals
 */
import fs from "node:fs"
import path from "node:path"
import { createModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createCapabilityProjectionRegistry,
  defineAdmittedCapability,
  scrubHostPathsForGuest,
  type AdmittedCapabilityDefinition,
  type CapabilityProjectionRegistry,
  type OpaqueHandleTable
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import type {
  PluginCliShimExecResult,
  PsiCapCliRequest
} from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import { Context, Effect, Option, Schema } from "effect"
import { normalizePluginCapabilities } from "./manifest.ts"
import { reconcilePlugins } from "./reconciler.ts"

const RawJsonSchema = Schema.fromJsonString(Schema.Json)
const decodeJsonOption = Schema.decodeUnknownOption(RawJsonSchema)

const IDENTIFIER_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

export type ParsedCapCliCommand =
  | {
      readonly action: "help"
    }
  | {
      readonly action: "list"
      readonly namespace?: string | undefined
      readonly json: boolean
    }
  | {
      readonly action: "schema"
      readonly namespace: string
      readonly name: string
    }
  | {
      readonly action: "invoke"
      readonly namespace: string
      readonly name: string
      readonly parsedArgs: unknown
      readonly pretty: boolean
    }
  | {
      readonly action: "error"
      readonly message: string
      readonly json: boolean
    }

export interface CapCliExecutionOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface RunCapCliOptions {
  readonly registry: CapabilityProjectionRegistry
  readonly handles?: OpaqueHandleTable | undefined
  readonly cwd?: string | undefined
  readonly workspaceRoot?: string | undefined
  readonly stdinText?: string | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

export function formatCapCliHelp(): string {
  return [
    "Usage: psi cap <namespace> <fn> [options]",
    "       psi cap list [--namespace <ns>] [--json]",
    "       psi cap schema <namespace> <fn>",
    "",
    "Invoke admitted plugin capabilities from shell scripts with Effect Schema validation.",
    "",
    "Commands:",
    "  <namespace> <fn>              Execute capability <namespace>.<fn> and print JSON output",
    "  list                          List admitted capability namespaces and function signatures",
    "  schema <namespace> <fn>       Print JSON Schema for capability <namespace>.<fn>",
    "",
    "Flags:",
    "  --json <payload>              JSON object arguments (use '-' to read JSON from stdin)",
    "  --stdin                       Read JSON arguments payload from standard input",
    "  --arg <key=value>             Set scalar/JSON field on arguments object",
    "  --namespace <ns>              Filter capability list to a single namespace",
    "  --pretty                      Pretty-print JSON output",
    "  -h, --help                    Show this help message"
  ].join("\n")
}

function coerceScalarOrJsonValue(raw: string): Schema.Json {
  const trimmed = raw.trim()
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (trimmed === "null") return null
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    const decoded = decodeJsonOption(trimmed)
    if (Option.isSome(decoded)) {
      return decoded.value
    }
  }
  return raw
}

export function parseCapCliArgs(
  argv: ReadonlyArray<string>,
  stdinText?: string
): ParsedCapCliCommand {
  const args = argv[0] === "cap" ? argv.slice(1) : [...argv]
  const jsonFlagPresent = args.some((a) => a === "--json" || a.startsWith("--json="))

  if (args.length === 0 || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    return { action: "help" }
  }

  if (args[0] === "list" || args[0] === "ls") {
    let namespace: string | undefined
    let json = false
    for (let i = 1; i < args.length; i += 1) {
      const tok = args[i]!
      if (tok === "--help" || tok === "-h") return { action: "help" }
      if (tok === "--json") {
        json = true
        continue
      }
      if (tok === "--namespace") {
        const next = args[i + 1]?.trim().toLowerCase()
        if (!next) {
          return { action: "error", message: "Missing value for --namespace.", json }
        }
        namespace = next
        i += 1
        continue
      }
      if (tok.startsWith("--namespace=")) {
        namespace = tok.slice("--namespace=".length).trim().toLowerCase()
        continue
      }
      if (!tok.startsWith("-") && !namespace) {
        namespace = tok.trim().toLowerCase()
        continue
      }
      return {
        action: "error",
        message: `Unknown flag '${tok}' for 'psi cap list'.`,
        json
      }
    }
    return {
      action: "list",
      ...(namespace ? { namespace } : {}),
      json
    }
  }

  if (args[0] === "schema" || args[0] === "describe") {
    const ns = args[1]?.trim().toLowerCase() ?? ""
    const fnName = args[2]?.trim() ?? ""
    if (!IDENTIFIER_SEGMENT_RE.test(ns) || !IDENTIFIER_SEGMENT_RE.test(fnName)) {
      return {
        action: "error",
        message: "Usage: psi cap schema <namespace> <fn>",
        json: jsonFlagPresent
      }
    }
    return { action: "schema", namespace: ns, name: fnName }
  }

  const positional: Array<string> = []
  let rawJsonPayload: string | undefined
  let readFromStdin = false
  let pretty = false
  const kvOverrides: Record<string, Schema.Json> = {}

  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i]!
    if (tok === "--help" || tok === "-h") {
      return { action: "help" }
    }
    if (tok === "--pretty") {
      pretty = true
      continue
    }
    if (tok === "--stdin") {
      readFromStdin = true
      continue
    }
    if (tok === "--json") {
      const next = args[i + 1]
      if (next === undefined) {
        return {
          action: "error",
          message: "Flag --json requires a JSON object payload (or '-' for stdin).",
          json: true
        }
      }
      if (next.trim() === "-") {
        readFromStdin = true
      } else {
        rawJsonPayload = next
      }
      i += 1
      continue
    }
    if (tok.startsWith("--json=")) {
      const val = tok.slice("--json=".length)
      if (val.trim() === "-") {
        readFromStdin = true
      } else {
        rawJsonPayload = val
      }
      continue
    }
    if (tok === "--arg") {
      const next = args[i + 1] ?? ""
      const eq = next.indexOf("=")
      if (eq <= 0) {
        return {
          action: "error",
          message: "Flag --arg requires '<key>=<value>'.",
          json: true
        }
      }
      kvOverrides[next.slice(0, eq).trim()] = coerceScalarOrJsonValue(next.slice(eq + 1))
      i += 1
      continue
    }
    if (tok.startsWith("--arg=")) {
      const body = tok.slice("--arg=".length)
      const eq = body.indexOf("=")
      if (eq <= 0) {
        return {
          action: "error",
          message: "Flag --arg requires '<key>=<value>'.",
          json: true
        }
      }
      kvOverrides[body.slice(0, eq).trim()] = coerceScalarOrJsonValue(body.slice(eq + 1))
      continue
    }
    if (tok.startsWith("--") && positional.length >= 2) {
      const eq = tok.indexOf("=")
      if (eq > 2) {
        const key = tok.slice(2, eq).trim()
        kvOverrides[key] = coerceScalarOrJsonValue(tok.slice(eq + 1))
        continue
      }
      const key = tok.slice(2).trim()
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        kvOverrides[key] = coerceScalarOrJsonValue(next)
        i += 1
        continue
      }
      kvOverrides[key] = true
      continue
    }
    if (tok.startsWith("-")) {
      return {
        action: "error",
        message: `Unknown flag '${tok}'. Run 'psi cap --help' for usage.`,
        json: true
      }
    }
    positional.push(tok)
  }

  // Support `psi cap <ns.fn>` shorthand as well as `psi cap <ns> <fn>`
  let namespace = ""
  let fnName = ""
  if (positional.length === 1 && positional[0]!.includes(".")) {
    const dot = positional[0]!.indexOf(".")
    namespace = positional[0]!.slice(0, dot).trim().toLowerCase()
    fnName = positional[0]!.slice(dot + 1).trim()
  } else {
    namespace = positional[0]?.trim().toLowerCase() ?? ""
    fnName = positional[1]?.trim() ?? ""
    if (positional[2] && rawJsonPayload === undefined && positional[2].trim().startsWith("{")) {
      rawJsonPayload = positional[2]
    }
  }

  if (!IDENTIFIER_SEGMENT_RE.test(namespace) || !IDENTIFIER_SEGMENT_RE.test(fnName)) {
    return {
      action: "error",
      message: "Usage: psi cap <namespace> <fn> [--json '<args>']",
      json: true
    }
  }

  const effectiveRawJson =
    readFromStdin || (rawJsonPayload === undefined && stdinText && stdinText.trim().length > 0)
      ? (stdinText ?? "").trim()
      : rawJsonPayload

  let baseArgs: Record<string, unknown> = {}
  if (effectiveRawJson !== undefined && effectiveRawJson.trim().length > 0) {
    const decoded = decodeJsonOption(effectiveRawJson)
    if (
      Option.isNone(decoded) ||
      decoded.value === null ||
      typeof decoded.value !== "object" ||
      Array.isArray(decoded.value)
    ) {
      return {
        action: "error",
        message: `Invalid JSON object arguments for 'psi cap ${namespace} ${fnName}'.`,
        json: true
      }
    }
    baseArgs = { ...(decoded.value as Record<string, unknown>) }
  }

  for (const [k, v] of Object.entries(kvOverrides)) {
    baseArgs[k] = v
  }

  return {
    action: "invoke",
    namespace,
    name: fnName,
    parsedArgs: baseArgs,
    pretty
  }
}

export const runCapCliEffect = (
  argv: ReadonlyArray<string>,
  options: RunCapCliOptions
): Effect.Effect<CapCliExecutionOutcome> =>
  Effect.gen(function* () {
    const parsed = parseCapCliArgs(argv, options.stdinText)

    if (parsed.action === "help") {
      return {
        exitCode: 0,
        stdout: `${formatCapCliHelp()}\n`,
        stderr: ""
      }
    }

    if (parsed.action === "error") {
      const errBody = parsed.json
        ? `${JSON.stringify({ ok: false, error: parsed.message })}\n`
        : `${parsed.message}\n`
      return {
        exitCode: 2,
        stdout: "",
        stderr: errBody
      }
    }

    if (parsed.action === "list") {
      const all = options.registry.listCapabilities()
      const filtered = parsed.namespace ? all.filter((c) => c.namespace === parsed.namespace) : all
      if (parsed.json) {
        return {
          exitCode: 0,
          stdout: `${JSON.stringify({ ok: true, capabilities: filtered }, null, 2)}\n`,
          stderr: ""
        }
      }
      if (filtered.length === 0) {
        return {
          exitCode: 0,
          stdout: "No admitted capabilities registered.\n",
          stderr: ""
        }
      }
      const lines = filtered.map((c) => `${c.namespace}.${c.name} — ${c.description}`)
      return {
        exitCode: 0,
        stdout: `${lines.join("\n")}\n`,
        stderr: ""
      }
    }

    if (parsed.action === "schema") {
      const matched = options.registry
        .listCapabilities()
        .find((c) => c.namespace === parsed.namespace && c.name === parsed.name)
      if (!matched) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `${JSON.stringify({ ok: false, error: `Unknown capability '${parsed.namespace}.${parsed.name}'.` })}\n`
        }
      }
      return {
        exitCode: 0,
        stdout: `${JSON.stringify(matched.inputJsonSchema, null, 2)}\n`,
        stderr: ""
      }
    }

    const invokeExit = yield* Effect.result(
      options.registry.invokeCliEffect({
        namespace: parsed.namespace,
        name: parsed.name,
        parsedArgs: parsed.parsedArgs,
        ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
        ...(options.handles ? { handles: options.handles } : {})
      })
    )

    if (invokeExit._tag === "Failure") {
      const err = invokeExit.failure
      const scrubbedErr = scrubHostPathsForGuest(
        {
          ok: false,
          errorKind: err._tag,
          message: err.message
        },
        options.workspaceRoot ?? options.cwd
      )
      return {
        exitCode: 1,
        stdout: "",
        stderr: `${JSON.stringify(scrubbedErr)}\n`
      }
    }

    const safeValue = scrubHostPathsForGuest(
      invokeExit.success,
      options.workspaceRoot ?? options.cwd
    )
    const serialized = parsed.pretty
      ? JSON.stringify(safeValue, null, 2)
      : JSON.stringify(safeValue)
    return {
      exitCode: 0,
      stdout: `${serialized}\n`,
      stderr: ""
    }
  })

const runCapCliBoundary = Effect.runPromiseWith(Context.empty())

export const runPluginCliBoundary = <A, E>(eff: Effect.Effect<A, E>): Promise<A> =>
  runCapCliBoundary(eff)

export async function runCapCli(
  argv: ReadonlyArray<string>,
  options: RunCapCliOptions
): Promise<number> {
  const outcome = await runCapCliBoundary(runCapCliEffect(argv, options))
  if (outcome.stdout.length > 0) {
    if (options.writeStdout) {
      options.writeStdout(outcome.stdout)
    } else {
      process.stdout.write(outcome.stdout)
    }
  }
  if (outcome.stderr.length > 0) {
    if (options.writeStderr) {
      options.writeStderr(outcome.stderr)
    } else {
      process.stderr.write(outcome.stderr)
    }
  }
  return outcome.exitCode
}

/**
 * Creates a `PluginCliShimBrokerOptions["onPsiInvoke"]` handler (`SPEC.md` §2.4) so child
 * `bash` shells invoking the staged `psi` binary (`psi cap <namespace> <fn> --json '...'`)
 * route over the host `0o600` Unix domain socket into `CapabilityProjectionRegistry`.
 */
export function createPsiCapShimDispatcher(options: {
  readonly registry: CapabilityProjectionRegistry
  readonly getHandles?: (() => OpaqueHandleTable | undefined) | undefined
  readonly workspaceRoot?: string | undefined
}): (req: PsiCapCliRequest) => Promise<PluginCliShimExecResult> {
  return async (req: PsiCapCliRequest): Promise<PluginCliShimExecResult> => {
    const sub = req.argv[0]?.trim() ?? ""
    if (sub === "--help" || sub === "-h") {
      return {
        exitCode: 0,
        stdout: `${formatCapCliHelp()}\n`,
        stderr: ""
      }
    }
    if (sub !== "cap") {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Unsupported child-shell psi subcommand '${sub}'. Use 'psi cap <namespace> <fn>'.\n`
      }
    }
    const stdinText = req.stdin.byteLength > 0 ? req.stdin.toString("utf8") : undefined
    const activeHandles = options.getHandles?.()
    const outcome = await runCapCliBoundary(
      runCapCliEffect(req.argv, {
        registry: options.registry,
        cwd: req.cwd,
        ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}),
        ...(activeHandles ? { handles: activeHandles } : {}),
        ...(stdinText !== undefined ? { stdinText } : {})
      })
    )
    return {
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr
    }
  }
}

export interface RunStandaloneCapCliOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly stdinText?: string | undefined
  readonly writeStdout?: ((chunk: string) => void) | undefined
  readonly writeStderr?: ((chunk: string) => void) | undefined
}

const AnyJsonStructSchema = Schema.Record(Schema.String, Schema.Json)

/**
 * Host CLI entrypoint for `psi cap ...`: reconciles active Tier-2 `mods` via
 * `ModWorkerSupervisor` when present, or fast-paths an empty registry when none are installed.
 */
export async function runStandaloneCapCli(
  argv: ReadonlyArray<string>,
  options: RunStandaloneCapCliOptions = {}
): Promise<number> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const parsed = parseCapCliArgs(argv, options.stdinText)
  if (parsed.action === "help") {
    return runCapCli(argv, {
      registry: createCapabilityProjectionRegistry([], { workspaceRoot: cwd }),
      cwd,
      workspaceRoot: cwd,
      stdinText: options.stdinText,
      writeStdout: options.writeStdout,
      writeStderr: options.writeStderr
    })
  }

  const catalog = reconcilePlugins({
    cwd,
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.pluginsRootDir !== undefined ? { pluginsRootDir: options.pluginsRootDir } : {})
  })
  const modEntries = catalog.entries.filter(
    (entry) =>
      entry.installed &&
      entry.enabled &&
      entry.integrityOk &&
      entry.blobDir !== null &&
      normalizePluginCapabilities(entry.effectiveSnapshot.capabilities).mods.length > 0
  )

  if (modEntries.length === 0) {
    return runCapCli(argv, {
      registry: createCapabilityProjectionRegistry([], { workspaceRoot: cwd }),
      cwd,
      workspaceRoot: cwd,
      stdinText: options.stdinText,
      writeStdout: options.writeStdout,
      writeStderr: options.writeStderr
    })
  }

  const supervisor = createModWorkerSupervisor({ workspaceRoot: cwd })
  try {
    const definitions: Array<AdmittedCapabilityDefinition<any, any>> = []
    for (const entry of modEntries) {
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      for (const modSlot of caps.mods) {
        const entryPath = path.join(entry.blobDir!, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) continue
        const code = fs.readFileSync(entryPath, "utf8")
        const modKey =
          caps.mods.length === 1
            ? entry.effectiveSnapshot.pluginId
            : `${entry.effectiveSnapshot.pluginId}#${modSlot.id}`
        const regExit = await runCapCliBoundary(
          Effect.result(supervisor.registerModEffect({ pluginId: modKey, code }))
        )
        if (regExit._tag === "Failure") continue
        for (const tool of regExit.success.tools) {
          definitions.push(
            defineAdmittedCapability({
              pluginId: entry.effectiveSnapshot.pluginId,
              namespace: entry.effectiveSnapshot.namespace,
              name: tool.name,
              description:
                tool.description || `Capability ${entry.effectiveSnapshot.namespace}.${tool.name}`,
              inputSchema: AnyJsonStructSchema,
              pricing: {
                priceMsat: entry.effectiveSnapshot.pricing.priceMsat,
                priceUsdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
              },
              execute: (args, ctx) =>
                supervisor
                  .invokeModToolEffect({
                    pluginId: modKey,
                    toolName: tool.name,
                    args,
                    handles: ctx.handles
                  })
                  .pipe(
                    Effect.map((out) => (out ?? null) as Schema.Json),
                    Effect.mapError((err) => err.message)
                  )
            })
          )
        }
      }
    }

    const registry = createCapabilityProjectionRegistry(definitions, { workspaceRoot: cwd })
    return await runCapCli(argv, {
      registry,
      cwd,
      workspaceRoot: cwd,
      stdinText: options.stdinText,
      writeStdout: options.writeStdout,
      writeStderr: options.writeStderr
    })
  } finally {
    await runCapCliBoundary(supervisor.closeEffect)
  }
}
