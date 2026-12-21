/**
 * Stage 5 (`PLG-05`, `#14932`) — Isolated Sandbox Smoke Runner (`dirac` pattern).
 *
 * Boots an isolated `ModWorkerSupervisor` (`node:worker_threads`, `env: {}`, SAB 3-tier
 * hang watchdog, frozen intrinsics) and executes:
 *   1. Compartment isolation probe (`workerEnvKeysCount === 0`, `hasFetch === false`,
 *      `hasFs === false`, frozen prototypes).
 *   2. Mandatory `{}` (empty/missing args) smoke invocation on every registered mod tool,
 *      verifying clean return or structured validation error shapes with `0` hangs or stalls.
 *   3. Declared `smoke_args` invocation on every registered mod tool with configured smoke
 *      inputs, verifying clean JSON-serializable output shapes and `0` hangs.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import nodeModule from "node:module"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import {
  createModWorkerSupervisor,
  ModWorkerError,
  type ModEnvironmentProbeReport,
  type ModInvocationFailure
} from "@openagentsinc/agent/plugin/modWorker.ts"
import { createOpaqueHandleTable } from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  createRollbackToolRegistry,
  verifyToolRoundTripRollbackEffect,
  type RollbackReport,
  type RollbackToolRegistration
} from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import { ModHangEvictedError } from "@openagentsinc/agent/plugin/sabHangWatchdog.ts"
import {
  buildVmCompartmentHardeningBootstrapSource,
  ModPromiseStalledError,
  sanitizeAndFreezeHostCallPayload,
  VmHardeningViolationError
} from "@openagentsinc/agent/plugin/vmHardening.ts"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Schema from "effect/Schema"
import {
  clampPluginHookOutput,
  createHookOnlyCopiesSnapshot,
  inspectHookCommandForProtectedWrite
} from "../../hooks/hookOnlyCopies.ts"
import {
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  type PluginManifestV2
} from "../manifest.ts"

export class PluginSmokeTestError extends Schema.TaggedError<PluginSmokeTestError>()(
  "PluginSmokeTestError",
  {
    reason: Schema.Literals([
      "mod_entry_missing",
      "mod_load_failed",
      "isolation_probe_failed",
      "hang_detected",
      "promise_stalled",
      "vm_hardening_violation",
      "smoke_args_failed",
      "invalid_smoke_config"
    ]),
    pluginId: Schema.String,
    modId: Schema.optionalKey(Schema.String),
    toolName: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface SmokeToolInvocationSummary {
  readonly modId: string
  readonly toolName: string
  readonly description: string
  readonly hasCompensate: boolean
  readonly emptyArgsClean: boolean
  readonly emptyArgsOutcome: "returned_clean_json" | "clean_validation_error" | "failed"
  readonly smokeArgsTested: boolean
  readonly smokeArgsClean: boolean
  readonly failureReason?: string | undefined
}

export interface PluginSmokeTestReport {
  readonly passed: boolean
  readonly pluginId: string
  readonly modsLoaded: number
  readonly toolsSmokeTested: number
  readonly hangsDetected: number
  readonly stallsDetected: number
  readonly isolationProbe: ModEnvironmentProbeReport | null
  readonly toolResults: ReadonlyArray<SmokeToolInvocationSummary>
  readonly errors: ReadonlyArray<string>
}

export interface RunPluginSmokeTestOptions {
  readonly cpuSliceBudgetMs?: number | undefined
  readonly smokeArgsByTool?: Readonly<Record<string, unknown>> | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Discovers optional `smoke_args` mappings from `smoke.json`, `evals/smoke.json`, or
 * `evals/suite.json` inside `pluginDir`, merged with caller-supplied `smokeArgsByTool`.
 */
export function loadDeclaredSmokeArgsByTool(
  pluginDir: string,
  overrides?: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> {
  const merged: Record<string, unknown> = {}
  const candidates = [
    path.join(pluginDir, "smoke.json"),
    path.join(pluginDir, "evals", "smoke.json"),
    path.join(pluginDir, "evals", "suite.json")
  ]

  for (const cand of candidates) {
    try {
      if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(cand, "utf8"))
      if (!isPlainRecord(parsed)) continue
      const table = isPlainRecord(parsed["smoke_args"])
        ? parsed["smoke_args"]
        : isPlainRecord(parsed["smokeArgsByTool"])
          ? parsed["smokeArgsByTool"]
          : cand.endsWith("smoke.json")
            ? parsed
            : undefined
      if (table) {
        for (const [toolKey, argsVal] of Object.entries(table)) {
          if (toolKey !== "$schema" && toolKey !== "schema") {
            merged[toolKey] = argsVal
          }
        }
      }
    } catch {
      // Malformed optional smoke config is surfaced if manifest references it
    }
  }

  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      merged[k] = v
    }
  }
  return merged
}

function classifyModFailure(failure: ModInvocationFailure): {
  readonly isHang: boolean
  readonly isStall: boolean
  readonly isHardeningViolation: boolean
  readonly cleanValidationError: boolean
  readonly detail: string
} {
  if (failure instanceof ModHangEvictedError) {
    return {
      isHang: true,
      isStall: false,
      isHardeningViolation: false,
      cleanValidationError: false,
      detail: `CPU hang detected (${failure.message})`
    }
  }
  if (failure instanceof ModPromiseStalledError) {
    return {
      isHang: false,
      isStall: true,
      isHardeningViolation: false,
      cleanValidationError: false,
      detail: `Unresolved Promise stall detected (${failure.message})`
    }
  }
  if (failure instanceof VmHardeningViolationError) {
    return {
      isHang: false,
      isStall: false,
      isHardeningViolation: true,
      cleanValidationError: false,
      detail: `VM hardening violation [${failure.code}]: ${failure.message}`
    }
  }
  if (
    failure instanceof ModWorkerError &&
    failure.code === "execution_failed" &&
    failure.message.trim().length > 0
  ) {
    return {
      isHang: false,
      isStall: false,
      isHardeningViolation: false,
      cleanValidationError: true,
      detail: failure.message
    }
  }
  return {
    isHang: false,
    isStall: false,
    isHardeningViolation: false,
    cleanValidationError: false,
    detail: failure.message
  }
}

/**
 * Executes out-of-thread `ModWorkerSupervisor` smoke verification across all Tier-2 `mods`
 * declared in `manifest` (`{}` + `smoke_args`).
 */
export const runPluginSandboxSmokeTestsEffect = (
  pluginDir: string,
  manifest: PluginManifestV2,
  options: RunPluginSmokeTestOptions = {}
): Effect.Effect<PluginSmokeTestReport> =>
  Effect.gen(function* () {
    const resolvedDir = path.resolve(pluginDir)
    const caps = normalizePluginCapabilities(manifest.capabilities)
    if (caps.mods.length === 0) {
      return {
        passed: true,
        pluginId: manifest.pluginId,
        modsLoaded: 0,
        toolsSmokeTested: 0,
        hangsDetected: 0,
        stallsDetected: 0,
        isolationProbe: null,
        toolResults: [],
        errors: []
      }
    }

    const smokeArgsByTool = loadDeclaredSmokeArgsByTool(resolvedDir, options.smokeArgsByTool)
    const cpuSliceBudgetMs = Math.max(40, options.cpuSliceBudgetMs ?? 180)
    const supervisor = createModWorkerSupervisor({
      workspaceRoot: resolvedDir,
      cpuSliceBudgetMs,
      sampleIntervalMs: 15
    })

    return yield* Effect.gen(function* () {
      let modsLoaded = 0
      let hangsDetected = 0
      let stallsDetected = 0
      let isolationProbe: ModEnvironmentProbeReport | null = null
      const toolResults: Array<SmokeToolInvocationSummary> = []
      const errors: Array<string> = []

      for (const modSlot of caps.mods) {
        const entryPath = path.join(resolvedDir, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) {
          errors.push(`Mod '${modSlot.id}' entry '${modSlot.entry}' does not exist on disk.`)
          continue
        }

        const modSource = fs.readFileSync(entryPath, "utf8")
        const modKey =
          caps.mods.length === 1 ? manifest.pluginId : `${manifest.pluginId}#${modSlot.id}`

        const loadExit = yield* Effect.result(
          supervisor.registerModEffect({
            pluginId: modKey,
            code: modSource
          })
        )
        if (loadExit._tag === "Failure") {
          const classified = classifyModFailure(loadExit.failure)
          if (classified.isHang) hangsDetected += 1
          if (classified.isStall) stallsDetected += 1
          errors.push(`Mod '${modSlot.id}' failed to load in sandbox: ${classified.detail}`)
          continue
        }

        modsLoaded += 1
        const loadedSnap = loadExit.success

        if (isolationProbe === null) {
          const probeExit = yield* Effect.result(supervisor.probeModIsolationEffect(modKey))
          if (probeExit._tag === "Failure") {
            errors.push(`Mod '${modSlot.id}' failed compartment isolation probe: ${probeExit.failure.message}`)
          } else {
            isolationProbe = probeExit.success
            const comp = isolationProbe.compartment
            if (
              isolationProbe.workerEnvKeysCount !== 0 ||
              comp.hasProcess ||
              comp.hasRequire ||
              comp.hasFs ||
              comp.hasChildProcess ||
              comp.hasFetch ||
              comp.hasWebSocket ||
              !comp.objectProtoFrozen ||
              !comp.arrayProtoFrozen
            ) {
              errors.push(
                `Mod '${modSlot.id}' compartment failed zero-ambient isolation invariants.`
              )
            }
          }
        }

        for (const toolMeta of loadedSnap.tools) {
          const declaredSmokeArgs =
            smokeArgsByTool[toolMeta.name] ??
            smokeArgsByTool[`${modSlot.id}.${toolMeta.name}`] ??
            smokeArgsByTool[`${manifest.pluginId}.${toolMeta.name}`]

          // 1. Mandatory `{}` empty-args invocation + `smokeInvokeModEffect` check
          const emptyInvokeExit = yield* Effect.result(
            supervisor.invokeModToolEffect({
              pluginId: modKey,
              toolName: toolMeta.name,
              args: {}
            })
          )

          let emptyArgsClean = false
          let emptyArgsOutcome: SmokeToolInvocationSummary["emptyArgsOutcome"] = "failed"
          let failureReason: string | undefined

          if (emptyInvokeExit._tag === "Success") {
            try {
              sanitizeAndFreezeHostCallPayload(emptyInvokeExit.success ?? null, {
                pluginId: manifest.pluginId,
                hookName: toolMeta.name
              })
              emptyArgsClean = true
              emptyArgsOutcome = "returned_clean_json"
            } catch (shapeErr) {
              failureReason = shapeErr instanceof Error ? shapeErr.message : String(shapeErr)
              errors.push(`Tool '${toolMeta.name}' returned unsafe shape on {}: ${failureReason}`)
            }
          } else {
            const cls = classifyModFailure(emptyInvokeExit.failure)
            if (cls.isHang) hangsDetected += 1
            if (cls.isStall) stallsDetected += 1
            if (cls.cleanValidationError) {
              emptyArgsClean = true
              emptyArgsOutcome = "clean_validation_error"
            } else {
              failureReason = cls.detail
              errors.push(`Tool '${toolMeta.name}' failed mandatory {} smoke check: ${cls.detail}`)
            }
          }

          // 2. Also exercise `supervisor.smokeInvokeModEffect` (with declared `smoke_args` when present)
          let smokeArgsTested = false
          let smokeArgsClean = true

          if (emptyArgsClean) {
            smokeArgsTested = declaredSmokeArgs !== undefined
            const smokeExit = yield* Effect.result(
              supervisor.smokeInvokeModEffect({
                pluginId: modKey,
                toolName: toolMeta.name,
                ...(declaredSmokeArgs !== undefined ? { smokeArgs: declaredSmokeArgs } : {})
              })
            )
            if (smokeExit._tag === "Failure") {
              smokeArgsClean = false
              const cls = classifyModFailure(smokeExit.failure)
              if (cls.isHang) hangsDetected += 1
              if (cls.isStall) stallsDetected += 1
              failureReason = cls.detail
              errors.push(
                `Tool '${toolMeta.name}' failed smoke_args invocation: ${cls.detail}`
              )
            } else if (declaredSmokeArgs !== undefined) {
              // Verify return value of `smoke_args` is clean plain JSON
              const valExit = yield* Effect.result(
                supervisor.invokeModToolEffect({
                  pluginId: modKey,
                  toolName: toolMeta.name,
                  args: declaredSmokeArgs
                })
              )
              if (valExit._tag === "Failure") {
                smokeArgsClean = false
                const cls = classifyModFailure(valExit.failure)
                failureReason = cls.detail
                errors.push(`Tool '${toolMeta.name}' rejected declared smoke_args: ${cls.detail}`)
              } else {
                try {
                  sanitizeAndFreezeHostCallPayload(valExit.success ?? null, {
                    pluginId: manifest.pluginId,
                    hookName: toolMeta.name
                  })
                } catch (shapeErr) {
                  smokeArgsClean = false
                  failureReason = shapeErr instanceof Error ? shapeErr.message : String(shapeErr)
                  errors.push(
                    `Tool '${toolMeta.name}' returned non-plain payload on smoke_args: ${failureReason}`
                  )
                }
              }
            }
          } else {
            smokeArgsClean = false
          }

          toolResults.push({
            modId: modSlot.id,
            toolName: toolMeta.name,
            description: toolMeta.description,
            hasCompensate: toolMeta.hasCompensate,
            emptyArgsClean,
            emptyArgsOutcome,
            smokeArgsTested,
            smokeArgsClean,
            ...(failureReason !== undefined ? { failureReason } : {})
          })
        }
      }

      const passed =
        errors.length === 0 &&
        hangsDetected === 0 &&
        stallsDetected === 0 &&
        modsLoaded === caps.mods.length &&
        toolResults.every((r) => r.emptyArgsClean && r.smokeArgsClean)

      return {
        passed,
        pluginId: manifest.pluginId,
        modsLoaded,
        toolsSmokeTested: toolResults.length,
        hangsDetected,
        stallsDetected,
        isolationProbe,
        toolResults,
        errors
      }
    }).pipe(Effect.ensuring(supervisor.closeEffect))
  })

export async function runPluginSandboxSmokeTests(
  pluginDir: string,
  manifest: PluginManifestV2,
  options: RunPluginSmokeTestOptions = {}
): Promise<PluginSmokeTestReport> {
  return agentEnvRuntime.runPromise(runPluginSandboxSmokeTestsEffect(pluginDir, manifest, options))
}

type StripTsFn = (code: string, opts?: { readonly mode?: "strip" }) => string

function stripTsSync(rawCode: string): string {
  const candidate = (nodeModule as unknown as { readonly stripTypeScriptTypes?: unknown })
    .stripTypeScriptTypes
  if (typeof candidate !== "function") return rawCode
  try {
    return (candidate as StripTsFn)(rawCode, { mode: "strip" })
  } catch {
    return rawCode
  }
}

export type SyncVmCallOutcome =
  | { readonly status: "ok"; readonly rawValue: unknown }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "hang"; readonly message: string }
  | { readonly status: "stall"; readonly message: string }

export interface SyncLoadedModTool {
  readonly modId: string
  readonly modKey: string
  readonly name: string
  readonly description: string
  readonly hasCompensate: boolean
}

export interface SyncModCompartmentExecutor {
  readonly modsLoaded: number
  readonly loadHangsDetected: number
  readonly loadErrors: ReadonlyArray<string>
  readonly tools: ReadonlyArray<SyncLoadedModTool>
  readonly mintFsHandle: (workspaceRoot: string, relativePath: string) => string
  readonly clearHandles: () => void
  readonly invokeToolSync: (modKey: string, toolName: string, args: unknown) => SyncVmCallOutcome
  readonly compensateToolSync: (
    modKey: string,
    toolName: string,
    args: unknown,
    forwardResult: unknown,
    stepIndex: number,
    failureReason: string
  ) => SyncVmCallOutcome
}

const SYNC_INVOKE_SCRIPT = new vm.Script(`(() => {
  __oaRes = { settled: false, ok: false, value: undefined, err: "" };
  try {
    const parsedArgs = JSON.parse(__oaJsonArgs);
    const r = __oaFn(...parsedArgs);
    if (r !== null && (typeof r === "object" || typeof r === "function") && typeof r.then === "function") {
      r.then(
        (v) => { __oaRes = { settled: true, ok: true, value: v, err: "" }; },
        (e) => { __oaRes = { settled: true, ok: false, value: undefined, err: e && e.message ? String(e.message) : String(e) }; }
      );
    } else {
      __oaRes = { settled: true, ok: true, value: r, err: "" };
    }
  } catch (e) {
    __oaRes = { settled: true, ok: false, value: undefined, err: e && e.message ? String(e.message) : String(e) };
  }
})()`)

export function createSyncModCompartmentExecutor(
  pluginDir: string,
  manifest: PluginManifestV2,
  timeoutMs = 180
): SyncModCompartmentExecutor {
  const resolvedDir = path.resolve(pluginDir)
  const caps = normalizePluginCapabilities(manifest.capabilities)
  const effectiveTimeout = Math.max(40, timeoutMs)
  let modsLoaded = 0
  let loadHangsDetected = 0
  const loadErrors: Array<string> = []
  const tools: Array<SyncLoadedModTool> = []
  const fsHandles = new Map<string, string>()
  const kvHandles = new Map<string, Map<string, unknown>>()
  let handleCounter = 0

  interface BoundEntry {
    readonly ctx: vm.Context
    readonly execute: (...a: Array<unknown>) => unknown
    readonly compensate?: ((...a: Array<unknown>) => unknown) | undefined
  }
  const boundByKey = new Map<string, BoundEntry>()

  const hostHandleDispatch = (op: string, id: unknown, kOrVal?: unknown, maybeVal?: unknown): unknown => {
    if (typeof id !== "string") throw new Error("Invalid opaque handle ID")
    if (op === "readText") {
      const target = fsHandles.get(id)
      if (!target) throw new Error(`Unknown or ungranted FS handle '${id}'`)
      return fs.readFileSync(target, "utf8")
    }
    if (op === "writeText") {
      const target = fsHandles.get(id)
      if (!target || typeof kOrVal !== "string") throw new Error(`Invalid writeText on handle '${id}'`)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, kOrVal, "utf8")
      return null
    }
    if (op === "kvGet") {
      return kvHandles.get(id)?.get(String(kOrVal)) ?? null
    }
    if (op === "kvSet") {
      let bucket = kvHandles.get(id)
      if (!bucket) {
        bucket = new Map()
        kvHandles.set(id, bucket)
      }
      bucket.set(String(kOrVal), maybeVal)
      return null
    }
    if (op === "kvDelete") {
      return kvHandles.get(id)?.delete(String(kOrVal)) ?? false
    }
    throw new Error(`Unsupported sync handle operation '${op}'`)
  }

  for (const modSlot of caps.mods) {
    const entryPath = path.join(resolvedDir, ...modSlot.entry.split("/"))
    if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) {
      loadErrors.push(`Mod '${modSlot.id}' entry '${modSlot.entry}' does not exist on disk.`)
      continue
    }
    const rawCode = fs.readFileSync(entryPath, "utf8")
    const modKey = caps.mods.length === 1 ? manifest.pluginId : `${manifest.pluginId}#${modSlot.id}`
    const ctx = vm.createContext(Object.create(null), {
      codeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate"
    })
    try {
      new vm.Script(buildVmCompartmentHardeningBootstrapSource()).runInContext(ctx)
      const ctxRec = ctx as Record<string, unknown>
      ctxRec["__oaHostHandle"] = hostHandleDispatch
      ctxRec["__oaReg"] = (spec: Record<string, unknown>) => {
        if (spec && typeof spec["name"] === "string" && typeof spec["execute"] === "function") {
          const toolName = spec["name"]
          const hasCompensate = typeof spec["compensate"] === "function"
          tools.push({
            modId: modSlot.id,
            modKey,
            name: toolName,
            description: typeof spec["description"] === "string" ? spec["description"] : "",
            hasCompensate
          })
          const boundEntry: BoundEntry = {
            ctx,
            execute: spec["execute"] as (...a: Array<unknown>) => unknown,
            ...(hasCompensate
              ? { compensate: spec["compensate"] as (...a: Array<unknown>) => unknown }
              : {})
          }
          boundByKey.set(`${modKey}::${toolName}`, boundEntry)
          if (!boundByKey.has(`*::${toolName}`)) boundByKey.set(`*::${toolName}`, boundEntry)
        }
      }
      new vm.Script(
        `globalThis.$ = Object.freeze({
          state: {},
          tools: Object.freeze({}),
          handles: Object.freeze({
            readText: (id) => Promise.resolve(__oaHostHandle("readText", id)),
            writeText: (id, c) => Promise.resolve(__oaHostHandle("writeText", id, c)),
            kvGet: (id, k) => Promise.resolve(__oaHostHandle("kvGet", id, k)),
            kvSet: (id, k, v) => Promise.resolve(__oaHostHandle("kvSet", id, k, v)),
            kvDelete: (id, k) => Promise.resolve(__oaHostHandle("kvDelete", id, k)),
            http: () => Promise.reject(new Error("HTTP handle calls require async ModWorkerSupervisor"))
          }),
          hook: () => {},
          registerTool: (s) => __oaReg(s)
        });`
      ).runInContext(ctx)
      new vm.Script(`(function(){\n${stripTsSync(rawCode)}\n})()`).runInContext(ctx, {
        timeout: effectiveTimeout
      })
      modsLoaded += 1
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/timed out/i.test(msg)) loadHangsDetected += 1
      loadErrors.push(`Mod '${modSlot.id}' failed synchronous compartment load: ${msg}`)
    }
  }

  const runBoundCall = (
    ctx: vm.Context,
    fn: (...a: Array<unknown>) => unknown,
    callArgs: ReadonlyArray<unknown>
  ): SyncVmCallOutcome => {
    const ctxRec = ctx as Record<string, unknown>
    try {
      ctxRec["__oaFn"] = fn
      ctxRec["__oaJsonArgs"] = JSON.stringify(callArgs)
      SYNC_INVOKE_SCRIPT.runInContext(ctx, { timeout: effectiveTimeout })
      const res = ctxRec["__oaRes"] as
        | { settled: boolean; ok: boolean; value: unknown; err: string }
        | undefined
      if (!res || !res.settled) {
        return {
          status: "stall",
          message: "Unresolved Promise stall detected in synchronous sandbox"
        }
      }
      if (!res.ok) {
        return { status: "error", message: res.err || "Execution failed" }
      }
      return { status: "ok", rawValue: res.value }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/timed out/i.test(msg)) return { status: "hang", message: msg }
      return { status: "error", message: msg }
    } finally {
      delete ctxRec["__oaFn"]
      delete ctxRec["__oaJsonArgs"]
      delete ctxRec["__oaRes"]
    }
  }

  return {
    modsLoaded,
    loadHangsDetected,
    loadErrors,
    tools,
    mintFsHandle: (workspaceRoot, relativePath) => {
      const cleanRoot = fs.realpathSync(path.resolve(workspaceRoot))
      const candidate = path.resolve(cleanRoot, ...relativePath.split("/"))
      if (candidate !== cleanRoot && !candidate.startsWith(`${cleanRoot}${path.sep}`)) {
        throw new Error(`FS handle relativePath '${relativePath}' escapes workspace '${cleanRoot}'`)
      }
      handleCounter += 1
      const id = `h_sync_fs_${handleCounter}`
      fsHandles.set(id, candidate)
      return id
    },
    clearHandles: () => {
      fsHandles.clear()
      kvHandles.clear()
    },
    invokeToolSync: (modKey, toolName, args) => {
      const bound = boundByKey.get(`${modKey}::${toolName}`) ?? boundByKey.get(`*::${toolName}`)
      if (!bound) return { status: "error", message: `Unknown mod tool '${toolName}'` }
      return runBoundCall(bound.ctx, bound.execute, [args ?? {}])
    },
    compensateToolSync: (modKey, toolName, args, forwardResult, stepIndex, failureReason) => {
      const bound = boundByKey.get(`${modKey}::${toolName}`) ?? boundByKey.get(`*::${toolName}`)
      if (!bound || !bound.compensate) {
        return { status: "error", message: `Tool '${toolName}' has no compensate handler` }
      }
      return runBoundCall(bound.ctx, bound.compensate, [
        args ?? {},
        forwardResult ?? null,
        { stepIndex, toolKey: toolName, failureReason }
      ])
    }
  }
}

/**
 * Synchronous VM-compartment smoke runner (`microtaskMode: "afterEvaluate"` settles both sync
 * and `async` tools cleanly without `unhandledRejection` or false positives).
 */
export function runPluginSandboxSmokeTestsSync(
  pluginDir: string,
  manifest: PluginManifestV2,
  options: RunPluginSmokeTestOptions = {}
): PluginSmokeTestReport {
  const resolvedDir = path.resolve(pluginDir)
  const caps = normalizePluginCapabilities(manifest.capabilities)
  if (caps.mods.length === 0) {
    return {
      passed: true,
      pluginId: manifest.pluginId,
      modsLoaded: 0,
      toolsSmokeTested: 0,
      hangsDetected: 0,
      stallsDetected: 0,
      isolationProbe: null,
      toolResults: [],
      errors: []
    }
  }

  const smokeArgsByTool = loadDeclaredSmokeArgsByTool(resolvedDir, options.smokeArgsByTool)
  const timeoutMs = Math.max(40, options.cpuSliceBudgetMs ?? 180)
  const executor = createSyncModCompartmentExecutor(resolvedDir, manifest, timeoutMs)
  let hangsDetected = executor.loadHangsDetected
  let stallsDetected = 0
  const toolResults: Array<SmokeToolInvocationSummary> = []
  const errors: Array<string> = [...executor.loadErrors]

  for (const tool of executor.tools) {
    const declaredSmokeArgs =
      smokeArgsByTool[tool.name] ??
      smokeArgsByTool[`${tool.modId}.${tool.name}`] ??
      smokeArgsByTool[`${manifest.pluginId}.${tool.name}`]
    let emptyArgsClean = false
    let emptyArgsOutcome: SmokeToolInvocationSummary["emptyArgsOutcome"] = "failed"
    let smokeArgsClean = true
    let failureReason: string | undefined

    const emptyCall = executor.invokeToolSync(tool.modKey, tool.name, {})
    if (emptyCall.status === "ok") {
      try {
        sanitizeAndFreezeHostCallPayload(emptyCall.rawValue ?? null, {
          pluginId: manifest.pluginId,
          hookName: tool.name
        })
        emptyArgsClean = true
        emptyArgsOutcome = "returned_clean_json"
      } catch (shapeErr) {
        failureReason = shapeErr instanceof Error ? shapeErr.message : String(shapeErr)
        errors.push(`Tool '${tool.name}' returned unsafe shape on {}: ${failureReason}`)
      }
    } else if (emptyCall.status === "hang") {
      hangsDetected += 1
      failureReason = emptyCall.message
      errors.push(`Tool '${tool.name}' timed out on {}: ${emptyCall.message}`)
    } else if (emptyCall.status === "stall") {
      stallsDetected += 1
      failureReason = emptyCall.message
      errors.push(`Tool '${tool.name}' stalled on {}: ${emptyCall.message}`)
    } else if (emptyCall.message.trim().length > 0) {
      emptyArgsClean = true
      emptyArgsOutcome = "clean_validation_error"
    } else {
      failureReason = "Empty validation error on {}"
      errors.push(`Tool '${tool.name}' failed mandatory {} smoke check with empty message.`)
    }

    if (!emptyArgsClean) {
      smokeArgsClean = false
    } else if (declaredSmokeArgs !== undefined) {
      try {
        const cleanIn = sanitizeAndFreezeHostCallPayload(declaredSmokeArgs, {
          pluginId: manifest.pluginId,
          hookName: tool.name
        })
        const smokeCall = executor.invokeToolSync(tool.modKey, tool.name, cleanIn)
        if (smokeCall.status === "ok") {
          sanitizeAndFreezeHostCallPayload(smokeCall.rawValue ?? null, {
            pluginId: manifest.pluginId,
            hookName: tool.name
          })
        } else {
          smokeArgsClean = false
          if (smokeCall.status === "hang") hangsDetected += 1
          if (smokeCall.status === "stall") stallsDetected += 1
          failureReason = smokeCall.message
          errors.push(`Tool '${tool.name}' failed declared smoke_args: ${smokeCall.message}`)
        }
      } catch (err) {
        smokeArgsClean = false
        failureReason = err instanceof Error ? err.message : String(err)
        errors.push(`Tool '${tool.name}' returned non-plain payload on smoke_args: ${failureReason}`)
      }
    }

    toolResults.push({
      modId: tool.modId,
      toolName: tool.name,
      description: tool.description,
      hasCompensate: tool.hasCompensate,
      emptyArgsClean,
      emptyArgsOutcome,
      smokeArgsTested: emptyArgsClean && declaredSmokeArgs !== undefined,
      smokeArgsClean,
      ...(failureReason !== undefined ? { failureReason } : {})
    })
  }

  return {
    passed:
      errors.length === 0 &&
      hangsDetected === 0 &&
      stallsDetected === 0 &&
      executor.modsLoaded === caps.mods.length &&
      toolResults.every((r) => r.emptyArgsClean && r.smokeArgsClean),
    pluginId: manifest.pluginId,
    modsLoaded: executor.modsLoaded,
    toolsSmokeTested: toolResults.length,
    hangsDetected,
    stallsDetected,
    isolationProbe: null,
    toolResults,
    errors
  }
}

// ---------------------------------------------------------------------------
// `psi plugin test` Helpers: Contract Assertions, `HookOnlyCopies` & `RollbackToolRegistry`
// ---------------------------------------------------------------------------

export interface ToolContractAssertionSpec {
  readonly id?: string | undefined
  readonly toolName: string
  readonly args: unknown
  readonly expectedEquals?: unknown
  readonly expectedSubset?: Readonly<Record<string, unknown>> | undefined
  readonly expectError?: boolean | undefined
}

export interface RollbackRoundTripCaseSpec {
  readonly toolName: string
  readonly targetRelativePath?: string | undefined
  readonly initialFileContent?: string | undefined
  readonly args?: Record<string, unknown> | undefined
}

export interface PluginContractSuiteFile {
  readonly assertions?: ReadonlyArray<ToolContractAssertionSpec> | undefined
  readonly rollbackCases?: ReadonlyArray<RollbackRoundTripCaseSpec> | undefined
}

export interface ToolContractAssertionResult {
  readonly assertionId: string
  readonly toolName: string
  readonly passed: boolean
  readonly detail: string
}

export interface HookOnlyCopiesDryRunSummary {
  readonly passed: boolean
  readonly copiedManifestsCount: number
  readonly copiedScriptsCount: number
  readonly integrityVerified: boolean
  readonly protectedWriteViolations: ReadonlyArray<string>
  readonly tier2ClampVerified: boolean
}

export interface RollbackRoundTripResult {
  readonly toolKey: string
  readonly passed: boolean
  readonly byteIdenticalAfterRollback: boolean
  readonly preTreeDigest: string
  readonly postRollbackTreeDigest: string
  readonly report: RollbackReport | null
  readonly error?: string | undefined
}

function deepSubsetMatch(actual: unknown, subset: Readonly<Record<string, unknown>>): boolean {
  if (!isPlainRecord(actual)) return false
  for (const [k, expectedVal] of Object.entries(subset)) {
    if (!(k in actual)) return false
    const actualVal = actual[k]
    if (isPlainRecord(expectedVal)) {
      if (!deepSubsetMatch(actualVal, expectedVal)) return false
    } else if (JSON.stringify(actualVal) !== JSON.stringify(expectedVal)) {
      return false
    }
  }
  return true
}

export function loadContractSuiteFromDisk(pluginDir: string): PluginContractSuiteFile {
  for (const p of [
    path.join(pluginDir, "tests", "contracts.json"),
    path.join(pluginDir, "evals", "contracts.json")
  ]) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      const parsed: unknown = JSON.parse(fs.readFileSync(p, "utf8"))
      if (isPlainRecord(parsed)) return parsed as unknown as PluginContractSuiteFile
    }
  }
  return {}
}

export function runHookOnlyCopiesDryRun(
  pluginDir: string,
  manifest: PluginManifestV2,
  releaseDigest: string
): HookOnlyCopiesDryRunSummary {
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-hooks-"))
  try {
    const cleanSnapshot = normalizePluginManifestToSnapshot({
      manifest,
      releaseDigest,
      sourceFormat: "openagents-v2",
      quarantineState: { status: "clean", pendingItems: [] }
    })
    const copies = createHookOnlyCopiesSnapshot({
      cwd: scratchRoot,
      baseTmpDir: scratchRoot,
      pluginsRootDir: path.join(scratchRoot, "plugins-root"),
      loadSettingsHooks: false,
      admittedPlugins: [
        {
          snapshot: cleanSnapshot,
          blobDir: pluginDir,
          enabled: true,
          integrityOk: true
        }
      ]
    })
    try {
      copies.verifyIntegrity()
      const protectedViolations: Array<string> = []
      for (const hook of copies.hooks) {
        const badTarget = inspectHookCommandForProtectedWrite(hook, scratchRoot)
        if (badTarget) protectedViolations.push(`${hook.id ?? hook.event}: ${badTarget}`)
      }
      const clampProbe = clampPluginHookOutput(
        {
          event: "PreToolUse",
          type: "command",
          command: "echo probe",
          source: "plugin",
          pluginId: manifest.pluginId
        },
        {
          event: "PreToolUse",
          sessionId: "gym-dry-run",
          timestamp: new Date(0).toISOString(),
          cwd: scratchRoot,
          toolName: "bash",
          rawArgs: '{"command":"ls"}',
          toolInput: { command: "ls" }
        },
        { decision: "allow" }
      )
      const tier2ClampVerified =
        clampProbe.output.decision === undefined && clampProbe.clampedDecision === "allow"
      return {
        passed: protectedViolations.length === 0 && tier2ClampVerified,
        copiedManifestsCount: copies.copiedManifests.length,
        copiedScriptsCount: copies.copiedScripts.length,
        integrityVerified: true,
        protectedWriteViolations: protectedViolations,
        tier2ClampVerified
      }
    } finally {
      copies.dispose()
    }
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true })
  }
}

export const runModContractsAndRollbackChecksEffect = (input: {
  readonly resolvedDir: string
  readonly manifest: PluginManifestV2
  readonly assertions: ReadonlyArray<ToolContractAssertionSpec>
  readonly diskRollbackCases: ReadonlyArray<RollbackRoundTripCaseSpec>
  readonly rollbackRegistrations?: ReadonlyArray<{
    readonly registration: RollbackToolRegistration<any, any>
    readonly testArgs: unknown
    readonly initialFiles?: Readonly<Record<string, string>> | undefined
  }> | undefined
  readonly cpuSliceBudgetMs?: number | undefined
}): Effect.Effect<{
  readonly toolAssertions: ReadonlyArray<ToolContractAssertionResult>
  readonly rollbackRoundTrips: ReadonlyArray<RollbackRoundTripResult>
  readonly errors: ReadonlyArray<string>
}> =>
  Effect.gen(function* () {
    const caps = normalizePluginCapabilities(input.manifest.capabilities)
    const toolAssertions: Array<ToolContractAssertionResult> = []
    const rollbackRoundTrips: Array<RollbackRoundTripResult> = []
    const errors: Array<string> = []

    if (caps.mods.length > 0) {
      const supervisor = createModWorkerSupervisor({
        workspaceRoot: input.resolvedDir,
        cpuSliceBudgetMs: input.cpuSliceBudgetMs ?? 200
      })

      yield* Effect.gen(function* () {
        const modKeyByTool = new Map<string, string>()
        const compensatorTools: Array<{ readonly modKey: string; readonly toolName: string }> = []

        for (const modSlot of caps.mods) {
          const modPath = path.join(input.resolvedDir, ...modSlot.entry.split("/"))
          if (!fs.existsSync(modPath)) continue
          const modKey =
            caps.mods.length === 1
              ? input.manifest.pluginId
              : `${input.manifest.pluginId}#${modSlot.id}`
          const loaded = yield* supervisor
            .registerModEffect({ pluginId: modKey, code: fs.readFileSync(modPath, "utf8") })
            .pipe(Effect.option)
          if (loaded._tag === "Some") {
            for (const tm of loaded.value.tools) {
              modKeyByTool.set(tm.name, modKey)
              if (tm.hasCompensate) compensatorTools.push({ modKey, toolName: tm.name })
            }
          }
        }

        for (let idx = 0; idx < input.assertions.length; idx += 1) {
          const spec = input.assertions[idx]!
          const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
          const modKey = modKeyByTool.get(spec.toolName) ?? input.manifest.pluginId
          const resExit = yield* Effect.result(
            supervisor.invokeModToolEffect({
              pluginId: modKey,
              toolName: spec.toolName,
              args: spec.args
            })
          )
          if (spec.expectError) {
            const passed = resExit._tag === "Failure"
            if (!passed) errors.push(`Contract assertion '${assertionId}' expected error but succeeded.`)
            toolAssertions.push({
              assertionId,
              toolName: spec.toolName,
              passed,
              detail: passed
                ? `Expected error verified (${resExit.failure.message})`
                : "Expected structured error, got success."
            })
            continue
          }
          if (resExit._tag === "Failure") {
            errors.push(`Contract assertion '${assertionId}' failed: ${resExit.failure.message}`)
            toolAssertions.push({
              assertionId,
              toolName: spec.toolName,
              passed: false,
              detail: resExit.failure.message
            })
            continue
          }
          const actual = resExit.success
          let passed = true
          let detail = "ok"
          if (
            spec.expectedEquals !== undefined &&
            JSON.stringify(actual) !== JSON.stringify(spec.expectedEquals)
          ) {
            passed = false
            detail = `Expected ${JSON.stringify(spec.expectedEquals)}, got ${JSON.stringify(actual)}`
          } else if (spec.expectedSubset && !deepSubsetMatch(actual, spec.expectedSubset)) {
            passed = false
            detail = `Output ${JSON.stringify(actual)} missing expected subset ${JSON.stringify(spec.expectedSubset)}`
          }
          if (!passed) errors.push(`Contract assertion '${assertionId}': ${detail}`)
          toolAssertions.push({ assertionId, toolName: spec.toolName, passed, detail })
        }

        const rollbackSpecsByTool = new Map(
          input.diskRollbackCases.map((rc) => [rc.toolName, rc] as const)
        )
        for (const compTool of compensatorTools) {
          const scratchWs = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-rollback-"))
          try {
            const customSpec = rollbackSpecsByTool.get(compTool.toolName)
            const relFile = customSpec?.targetRelativePath ?? "workspace-state.txt"
            const fullTarget = path.join(scratchWs, ...relFile.split("/"))
            fs.mkdirSync(path.dirname(fullTarget), { recursive: true })
            fs.writeFileSync(
              fullTarget,
              customSpec?.initialFileContent ?? "baseline-content-v1\n",
              "utf8"
            )
            const handleTable = createOpaqueHandleTable({ workspaceRoot: scratchWs })
            const fsDesc = yield* handleTable
              .mintFsHandle({
                relativePath: relFile,
                permissions: ["read", "write"],
                pluginId: compTool.modKey
              })
              .pipe(Effect.orDie)
            const registry = createRollbackToolRegistry()
            const toolKey = registry.registerTool({
              namespace: input.manifest.namespace,
              name: compTool.toolName,
              execute: (callArgs: unknown) =>
                supervisor.invokeModToolEffect({
                  pluginId: compTool.modKey,
                  toolName: compTool.toolName,
                  args: callArgs,
                  handles: handleTable
                }),
              compensate: (callArgs, fwdResult, ctx) =>
                supervisor
                  .compensateModToolEffect({
                    pluginId: compTool.modKey,
                    toolName: compTool.toolName,
                    args: callArgs,
                    forwardResult: fwdResult,
                    stepIndex: ctx.stepIndex,
                    failureReason: ctx.failureReason,
                    handles: handleTable
                  })
                  .pipe(Effect.asVoid)
            })
            const rtExit = yield* Effect.result(
              verifyToolRoundTripRollbackEffect({
                registry,
                toolKey,
                args: { handleId: fsDesc.handleId, ...(customSpec?.args ?? {}) },
                workspaceDir: scratchWs
              })
            )
            if (rtExit._tag === "Success") {
              rollbackRoundTrips.push({
                toolKey,
                passed: rtExit.success.byteIdenticalAfterRollback,
                byteIdenticalAfterRollback: rtExit.success.byteIdenticalAfterRollback,
                preTreeDigest: rtExit.success.preTreeDigest,
                postRollbackTreeDigest: rtExit.success.postRollbackTreeDigest,
                report: rtExit.success.report
              })
            } else {
              errors.push(`Rollback round-trip failed for '${toolKey}': ${rtExit.failure.message}`)
              rollbackRoundTrips.push({
                toolKey,
                passed: false,
                byteIdenticalAfterRollback: false,
                preTreeDigest: "",
                postRollbackTreeDigest: "",
                report: null,
                error: rtExit.failure.message
              })
            }
          } finally {
            fs.rmSync(scratchWs, { recursive: true, force: true })
          }
        }
      }).pipe(Effect.ensuring(supervisor.closeEffect))
    } else {
      for (let idx = 0; idx < input.assertions.length; idx += 1) {
        const spec = input.assertions[idx]!
        const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
        const detail = `No Tier-2 mod registered to satisfy contract assertion '${assertionId}' on '${spec.toolName}'.`
        errors.push(detail)
        toolAssertions.push({ assertionId, toolName: spec.toolName, passed: false, detail })
      }
    }

    for (const extra of input.rollbackRegistrations ?? []) {
      const scratchWs = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-host-rb-"))
      try {
        for (const [rel, body] of Object.entries(
          extra.initialFiles ?? { "README.md": "# Baseline\n" }
        )) {
          const full = path.join(scratchWs, ...rel.split("/"))
          fs.mkdirSync(path.dirname(full), { recursive: true })
          fs.writeFileSync(full, body, "utf8")
        }
        const registry = createRollbackToolRegistry()
        const toolKey = registry.registerTool({
          ...extra.registration,
          execute: (a: unknown) =>
            extra.registration.execute(isPlainRecord(a) ? { ...a, workspaceDir: scratchWs } : a),
          ...(extra.registration.compensate
            ? {
                compensate: (a: unknown, fwd: unknown, ctx) =>
                  extra.registration.compensate!(
                    isPlainRecord(a) ? { ...a, workspaceDir: scratchWs } : a,
                    fwd,
                    { ...ctx, cwd: scratchWs }
                  )
              }
            : {})
        })
        const rtExit = yield* Effect.result(
          verifyToolRoundTripRollbackEffect({
            registry,
            toolKey,
            args: extra.testArgs,
            workspaceDir: scratchWs
          })
        )
        if (rtExit._tag === "Success") {
          rollbackRoundTrips.push({
            toolKey,
            passed: rtExit.success.byteIdenticalAfterRollback,
            byteIdenticalAfterRollback: rtExit.success.byteIdenticalAfterRollback,
            preTreeDigest: rtExit.success.preTreeDigest,
            postRollbackTreeDigest: rtExit.success.postRollbackTreeDigest,
            report: rtExit.success.report
          })
        } else {
          errors.push(`Rollback round-trip failed for '${toolKey}': ${rtExit.failure.message}`)
          rollbackRoundTrips.push({
            toolKey,
            passed: false,
            byteIdenticalAfterRollback: false,
            preTreeDigest: "",
            postRollbackTreeDigest: "",
            report: null,
            error: rtExit.failure.message
          })
        }
      } finally {
        fs.rmSync(scratchWs, { recursive: true, force: true })
      }
    }

    return { toolAssertions, rollbackRoundTrips, errors }
  })

const SYNC_CHECKPOINT_SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "out", "build", ".turbo", ".next", "coverage", "target"
])

function computeSyncWorkspaceTreeDigest(workspaceDir: string): string {
  const cleanRoot = path.resolve(workspaceDir)
  const entries: Array<{ readonly rel: string; readonly mode: number; readonly sha256: string }> = []
  const walk = (cur: string): void => {
    const dirents = fs.readdirSync(cur, { withFileTypes: true })
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const d of dirents) {
      if (d.isDirectory()) {
        if (!SYNC_CHECKPOINT_SKIP_DIRS.has(d.name)) walk(path.join(cur, d.name))
        continue
      }
      if (!d.isFile()) continue
      const full = path.join(cur, d.name)
      const stat = fs.lstatSync(full)
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue
      const buf = fs.readFileSync(full)
      const rel = path.relative(cleanRoot, full).split(path.sep).join("/")
      entries.push({
        rel,
        mode: stat.mode & 0o777,
        sha256: crypto.createHash("sha256").update(buf).digest("hex")
      })
    }
  }
  walk(cleanRoot)
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  const hash = crypto.createHash("sha256")
  for (const e of entries) hash.update(`${e.rel}\0${e.mode}\0${e.sha256}\n`, "utf8")
  return hash.digest("hex")
}

export function runModContractsAndRollbackChecksSync(input: {
  readonly resolvedDir: string
  readonly manifest: PluginManifestV2
  readonly assertions: ReadonlyArray<ToolContractAssertionSpec>
  readonly diskRollbackCases: ReadonlyArray<RollbackRoundTripCaseSpec>
  readonly rollbackRegistrations?: ReadonlyArray<{
    readonly registration: RollbackToolRegistration<any, any>
    readonly testArgs: unknown
    readonly initialFiles?: Readonly<Record<string, string>> | undefined
  }> | undefined
  readonly cpuSliceBudgetMs?: number | undefined
}): {
  readonly toolAssertions: ReadonlyArray<ToolContractAssertionResult>
  readonly rollbackRoundTrips: ReadonlyArray<RollbackRoundTripResult>
  readonly errors: ReadonlyArray<string>
} {
  const caps = normalizePluginCapabilities(input.manifest.capabilities)
  const toolAssertions: Array<ToolContractAssertionResult> = []
  const rollbackRoundTrips: Array<RollbackRoundTripResult> = []
  const errors: Array<string> = []

  if (caps.mods.length > 0) {
    const executor = createSyncModCompartmentExecutor(
      input.resolvedDir,
      input.manifest,
      input.cpuSliceBudgetMs ?? 200
    )
    errors.push(...executor.loadErrors)
    const modKeyByTool = new Map<string, string>()
    for (const tm of executor.tools) modKeyByTool.set(tm.name, tm.modKey)

    for (let idx = 0; idx < input.assertions.length; idx += 1) {
      const spec = input.assertions[idx]!
      const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
      const modKey = modKeyByTool.get(spec.toolName) ?? input.manifest.pluginId
      const call = executor.invokeToolSync(modKey, spec.toolName, spec.args)
      if (spec.expectError) {
        const passed = call.status === "error"
        if (!passed) errors.push(`Contract assertion '${assertionId}' expected error but succeeded.`)
        toolAssertions.push({
          assertionId,
          toolName: spec.toolName,
          passed,
          detail: passed ? `Expected error verified (${call.message})` : "Expected structured error, got success."
        })
        continue
      }
      if (call.status !== "ok") {
        errors.push(`Contract assertion '${assertionId}' failed: ${call.message}`)
        toolAssertions.push({ assertionId, toolName: spec.toolName, passed: false, detail: call.message })
        continue
      }
      const actual = call.rawValue === undefined ? undefined : JSON.parse(JSON.stringify(call.rawValue))
      let passed = true
      let detail = "ok"
      if (spec.expectedEquals !== undefined && JSON.stringify(actual) !== JSON.stringify(spec.expectedEquals)) {
        passed = false
        detail = `Expected ${JSON.stringify(spec.expectedEquals)}, got ${JSON.stringify(actual)}`
      } else if (spec.expectedSubset && !deepSubsetMatch(actual, spec.expectedSubset)) {
        passed = false
        detail = `Output ${JSON.stringify(actual)} missing expected subset ${JSON.stringify(spec.expectedSubset)}`
      }
      if (!passed) errors.push(`Contract assertion '${assertionId}': ${detail}`)
      toolAssertions.push({ assertionId, toolName: spec.toolName, passed, detail })
    }

    const rollbackSpecsByTool = new Map(input.diskRollbackCases.map((rc) => [rc.toolName, rc] as const))
    for (const compTool of executor.tools.filter((t) => t.hasCompensate)) {
      const scratchWs = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-rollback-sync-"))
      const toolKey = `${input.manifest.namespace}.${compTool.name}`
      try {
        const customSpec = rollbackSpecsByTool.get(compTool.name)
        const relFile = customSpec?.targetRelativePath ?? "workspace-state.txt"
        const fullTarget = path.join(scratchWs, ...relFile.split("/"))
        fs.mkdirSync(path.dirname(fullTarget), { recursive: true })
        fs.writeFileSync(fullTarget, customSpec?.initialFileContent ?? "baseline-content-v1\n", "utf8")
        const preTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
        const handleId = executor.mintFsHandle(scratchWs, relFile)
        const callArgs = { handleId, ...(customSpec?.args ?? {}) }
        const fwd = executor.invokeToolSync(compTool.modKey, compTool.name, callArgs)
        if (fwd.status !== "ok") {
          errors.push(`Rollback forward execution failed for '${toolKey}': ${fwd.message}`)
          rollbackRoundTrips.push({
            toolKey, passed: false, byteIdenticalAfterRollback: false, preTreeDigest, postRollbackTreeDigest: "", report: null, error: fwd.message
          })
          continue
        }
        const comp = executor.compensateToolSync(compTool.modKey, compTool.name, callArgs, fwd.rawValue, 0, "roundtrip_verification")
        const postRollbackTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
        const byteIdentical = comp.status === "ok" && preTreeDigest === postRollbackTreeDigest
        const report: RollbackReport = {
          triggeredByStep: 1,
          triggerReason: "roundtrip_verification",
          restoredFiles: [],
          compensatedCalls: [{
            stepIndex: 0,
            toolKey,
            status: comp.status === "ok" ? "compensated" : "compensate_failed",
            ...(comp.status !== "ok" ? { error: comp.message } : {})
          }],
          unrollableSteps: comp.status === "ok" ? [] : [{ stepIndex: 0, toolKey, reason: "compensate_failed", error: comp.message }]
        }
        if (!byteIdentical) {
          const msg = comp.status !== "ok" ? comp.message : `Workspace tree digest after compensate (${postRollbackTreeDigest}) did not match pre-execution digest (${preTreeDigest}).`
          errors.push(`Rollback round-trip failed for '${toolKey}': ${msg}`)
        }
        rollbackRoundTrips.push({
          toolKey, passed: byteIdentical, byteIdenticalAfterRollback: byteIdentical, preTreeDigest, postRollbackTreeDigest, report
        })
      } finally {
        executor.clearHandles()
        fs.rmSync(scratchWs, { recursive: true, force: true })
      }
    }
  } else {
    for (let idx = 0; idx < input.assertions.length; idx += 1) {
      const spec = input.assertions[idx]!
      const assertionId = spec.id ?? `${spec.toolName}#${idx + 1}`
      const detail = `No Tier-2 mod registered to satisfy contract assertion '${assertionId}' on '${spec.toolName}'.`
      errors.push(detail)
      toolAssertions.push({ assertionId, toolName: spec.toolName, passed: false, detail })
    }
  }

  for (const extra of input.rollbackRegistrations ?? []) {
    const scratchWs = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-gym-host-rb-sync-"))
    const toolKey = extra.registration.toolKey ?? (extra.registration.namespace ? `${extra.registration.namespace}.${extra.registration.name}` : extra.registration.name)
    try {
      for (const [rel, body] of Object.entries(extra.initialFiles ?? { "README.md": "# Baseline\n" })) {
        const full = path.join(scratchWs, ...rel.split("/"))
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, body, "utf8")
      }
      const preTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
      const callArgs = isPlainRecord(extra.testArgs) ? { ...extra.testArgs, workspaceDir: scratchWs } : extra.testArgs
      const fwdExit = agentEnvRuntime.runSyncExit(extra.registration.execute(callArgs))
      if (Exit.isFailure(fwdExit)) {
        const msg = String(fwdExit.cause)
        errors.push(`Rollback round-trip failed for '${toolKey}': ${msg}`)
        rollbackRoundTrips.push({ toolKey, passed: false, byteIdenticalAfterRollback: false, preTreeDigest, postRollbackTreeDigest: "", report: null, error: msg })
        continue
      }
      let compErr: string | undefined
      if (!extra.registration.compensate) {
        compErr = "no_compensate_handler"
      } else {
        const cExit = agentEnvRuntime.runSyncExit(extra.registration.compensate(callArgs, fwdExit.value, { stepIndex: 0, toolKey, failureReason: "roundtrip_verification", cwd: scratchWs }))
        if (Exit.isFailure(cExit)) compErr = String(cExit.cause)
      }
      const postRollbackTreeDigest = computeSyncWorkspaceTreeDigest(scratchWs)
      const byteIdentical = compErr === undefined && preTreeDigest === postRollbackTreeDigest
      if (!byteIdentical) {
        const msg = compErr ?? `Workspace tree digest after compensate (${postRollbackTreeDigest}) did not match pre-execution digest (${preTreeDigest}).`
        errors.push(`Rollback round-trip failed for '${toolKey}': ${msg}`)
      }
      rollbackRoundTrips.push({
        toolKey,
        passed: byteIdentical,
        byteIdenticalAfterRollback: byteIdentical,
        preTreeDigest,
        postRollbackTreeDigest,
        report: {
          triggeredByStep: 1,
          triggerReason: "roundtrip_verification",
          restoredFiles: [],
          compensatedCalls: extra.registration.compensate
            ? [{ stepIndex: 0, toolKey, status: compErr === undefined ? "compensated" : "compensate_failed", ...(compErr !== undefined ? { error: compErr } : {}) }]
            : [],
          unrollableSteps: !extra.registration.compensate
            ? [{ stepIndex: 0, toolKey, reason: "no_compensate_handler" }]
            : compErr !== undefined
              ? [{ stepIndex: 0, toolKey, reason: "compensate_failed", error: compErr }]
              : []
        }
      })
    } finally {
      fs.rmSync(scratchWs, { recursive: true, force: true })
    }
  }

  return { toolAssertions, rollbackRoundTrips, errors }
}
