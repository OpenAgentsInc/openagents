// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 out-of-main-thread modWorker supervisor, <250ms SAB 3-tier hang blame/respawn & innocent $.state preservation)
import nodeModule from "node:module"
import { setInterval as watchIntervals } from "node:timers/promises"
import vm from "node:vm"
import { Worker } from "node:worker_threads"
import { Context, Effect, Layer, Schema, type Scope } from "effect"
import {
  buildModWorkerThreadEvalSource,
  type ModWorkerGuestToHostMessage,
  type ModWorkerHostToGuestMessage,
  type ModWorkerRegisteredHookMeta,
  type ModWorkerRegisteredToolMeta,
  type ModWorkerStructuredErrorShape
} from "./modWorkerEntry.ts"
import {
  OPAQUE_CAPABILITY_ERROR_CODES,
  OpaqueCapabilityError,
  REVOKED_HANDLE_REASONS,
  RevokedHandleError,
  scrubHostPathsForGuest,
  type OpaqueCapabilityErrorCode,
  type OpaqueHandleTable,
  type RevokedHandleReason
} from "./opaqueHandles.ts"
import {
  createSabWatchdogBuffer,
  DEFAULT_SAB_CPU_SLICE_BUDGET_MS,
  evaluateSabWatchdogSample,
  ModHangEvictedError,
  sabMarkFaulted,
  sabSampleWatchdogState,
  type SabWatchdogBuffer,
  type SabWatchdogHangBlame,
  type SabWatchdogSlotResolver
} from "./sabHangWatchdog.ts"
import {
  buildVmCompartmentHardeningBootstrapSource,
  ModPromiseStalledError,
  PostApprovalMutationError,
  rewriteDynamicImportExpressions,
  sanitizeAndFreezeHostCallPayload,
  unwrapPostApprovalProxy,
  verifyPostApprovalInputUnchanged,
  VmHardeningViolationError,
  type VmHardeningViolationCode,
  VM_HARDENING_VIOLATION_CODES
} from "./vmHardening.ts"

export const MOD_WORKER_DEFAULT_SAMPLE_MS = 15 as const
export const MOD_WORKER_DEFAULT_CPU_SLICE_MS = 100 as const
export const MOD_WORKER_DEFAULT_MAX_HEAP_MB = 256 as const

export class ModWorkerError extends Schema.TaggedError<ModWorkerError>()("ModWorkerError", {
  code: Schema.Literals([
    "worker_closed",
    "worker_crashed",
    "plugin_not_found",
    "plugin_load_failed",
    "syntax_error",
    "execution_failed"
  ]),
  pluginId: Schema.optionalKey(Schema.String),
  hookName: Schema.optionalKey(Schema.String),
  message: Schema.String
}) {}

export class ModQuarantinedError extends Schema.TaggedError<ModQuarantinedError>()(
  "ModQuarantinedError",
  {
    pluginId: Schema.String,
    reason: Schema.String,
    blamedHookName: Schema.optionalKey(Schema.String),
    evictedAtMs: Schema.Number,
    message: Schema.String
  }
) {}

export type ModInvocationFailure =
  | ModHangEvictedError
  | ModPromiseStalledError
  | VmHardeningViolationError
  | PostApprovalMutationError
  | ModQuarantinedError
  | RevokedHandleError
  | OpaqueCapabilityError
  | ModWorkerError

export interface ModEvictionRecord {
  readonly pluginId: string
  readonly reason: "sync_hang" | "manual_revocation" | "security_violation"
  readonly blamedHookName?: string | undefined
  readonly elapsedGuestCpuMs?: number | undefined
  readonly epochStamp?: number | undefined
  readonly evictedAtMs: number
}

export interface ModHostToolCapability {
  readonly key: string
  readonly namespace: string
  readonly name: string
  readonly execute: (
    args: unknown,
    callerPluginId: string
  ) => Effect.Effect<unknown, unknown>
}

export interface ModWorkerSupervisorOptions {
  readonly workspaceRoot?: string | undefined
  readonly cpuSliceBudgetMs?: number | undefined
  readonly sampleIntervalMs?: number | undefined
  readonly maxOldGenerationSizeMb?: number | undefined
  readonly maxProxyDepth?: number | undefined
  readonly maxBindDepth?: number | undefined
  readonly stackHeadroomFrames?: number | undefined
  readonly hostTools?: ReadonlyArray<ModHostToolCapability> | undefined
  readonly defaultHandles?: OpaqueHandleTable | undefined
  readonly workerMode?: "worker_threads" | "compartment_fallback" | undefined
  readonly onPluginEvicted?: ((record: ModEvictionRecord) => void) | undefined
}

export interface RegisteredModSnapshot {
  readonly pluginId: string
  readonly pluginSlotIndex: number
  readonly tools: ReadonlyArray<ModWorkerRegisteredToolMeta>
  readonly hooks: ReadonlyArray<ModWorkerRegisteredHookMeta>
  readonly committedState: unknown
}

export interface ModEnvironmentProbeReport {
  readonly workerEnvKeysCount: number
  readonly compartment: {
    readonly hasProcess: boolean
    readonly hasRequire: boolean
    readonly hasFs: boolean
    readonly hasChildProcess: boolean
    readonly hasFetch: boolean
    readonly hasWebSocket: boolean
    readonly hasSharedArrayBuffer: boolean
    readonly objectProtoFrozen: boolean
    readonly arrayProtoFrozen: boolean
    readonly functionProtoFrozen: boolean
    readonly promiseProtoFrozen: boolean
  }
}

export interface ModWorkerSupervisor {
  readonly registerModEffect: (input: {
    readonly pluginId: string
    readonly code: string
    readonly initialState?: unknown
  }) => Effect.Effect<RegisteredModSnapshot, ModInvocationFailure>
  readonly invokeModToolEffect: (input: {
    readonly pluginId: string
    readonly toolName: string
    readonly args?: unknown
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<unknown, ModInvocationFailure>
  readonly compensateModToolEffect: (input: {
    readonly pluginId: string
    readonly toolName: string
    readonly args: unknown
    readonly forwardResult: unknown
    readonly stepIndex: number
    readonly failureReason: string
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<unknown, ModInvocationFailure>
  readonly invokeModHooksEffect: (input: {
    readonly pluginId?: string | undefined
    readonly stage: "execute.before" | "execute.after"
    readonly postApprovalImmutable?: boolean | undefined
    readonly event: {
      readonly tool: string
      readonly sessionID: string
      readonly callID: string
      readonly input: unknown
      readonly status?: "completed" | "error" | undefined
      readonly result?: unknown
      readonly error?: unknown
    }
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<void, ModInvocationFailure>
  readonly evalBatchInWorkerEffect: (input: {
    readonly code: string
    readonly pluginId?: string | undefined
    readonly handles?: OpaqueHandleTable | undefined
  }) => Effect.Effect<unknown, ModInvocationFailure>
  readonly evalBatchProgramInWorkerEffect: (input: {
    readonly code: string
    readonly pluginId?: string | undefined
    readonly handles?: OpaqueHandleTable | undefined
    readonly batchTools?: ReadonlyArray<{
      readonly key: string
      readonly namespace: string
      readonly name: string
      readonly description?: string | undefined
    }> | undefined
    readonly initialStoreEntries?: ReadonlyArray<readonly [string, string]> | undefined
    readonly maxStoreBytes?: number | undefined
    readonly onBatchToolCall?: ((
      toolKey: string,
      payload: unknown
    ) => Promise<{
      readonly ok: boolean
      readonly value?: unknown
      readonly kind?: string | undefined
      readonly message?: string | undefined
    }>) | undefined
    readonly onBatchCheckpoint?: ((label: string, summaryJson: string) => Promise<void>) | undefined
    readonly onLogsAndStore?: ((
      logs: ReadonlyArray<string>,
      storeEntries: ReadonlyArray<readonly [string, string]>
    ) => void) | undefined
  }) => Effect.Effect<
    {
      readonly value: unknown
      readonly logs: ReadonlyArray<string>
      readonly storeEntries: ReadonlyArray<readonly [string, string]>
    },
    ModInvocationFailure
  >
  readonly probeModIsolationEffect: (
    pluginId: string
  ) => Effect.Effect<ModEnvironmentProbeReport, ModInvocationFailure>
  readonly smokeInvokeModEffect: (input: {
    readonly pluginId: string
    readonly toolName: string
    readonly smokeArgs?: unknown
  }) => Effect.Effect<
    {
      readonly emptyArgsClean: boolean
      readonly smokeArgsClean: boolean
    },
    ModInvocationFailure
  >
  readonly getPluginCommittedState: (pluginId: string) => unknown
  readonly listEvictedPlugins: () => ReadonlyArray<ModEvictionRecord>
  readonly isPluginEvicted: (pluginId: string) => boolean
  readonly evictPluginEffect: (
    pluginId: string,
    reason?: "manual_revocation" | "security_violation"
  ) => Effect.Effect<ModEvictionRecord>
  readonly respawnCount: () => number
  readonly closeEffect: Effect.Effect<void>
}

type StripTsFn = (code: string, opts?: { readonly mode?: "strip" }) => string

function stripErasableTsIfSupported(rawCode: string): string {
  const candidate = (nodeModule as unknown as { readonly stripTypeScriptTypes?: unknown })
    .stripTypeScriptTypes
  if (typeof candidate !== "function") {
    return rawCode
  }
  try {
    return (candidate as StripTsFn)(rawCode, { mode: "strip" })
  } catch {
    // Allow guest syntax errors to surface deterministically from vm.Script with exact diagnostics.
    return rawCode
  }
}

const VALID_HARDENING_CODES = new Set<string>(VM_HARDENING_VIOLATION_CODES)
const VALID_REVOKED_REASONS = new Set<string>(REVOKED_HANDLE_REASONS)
const VALID_OPAQUE_CAP_CODES = new Set<string>(OPAQUE_CAPABILITY_ERROR_CODES)

function mapGuestErrorToTaggedFailure(
  pluginId: string,
  hookName: string,
  toolForMutation: string,
  err?: ModWorkerStructuredErrorShape
): ModInvocationFailure {
  if (!err) {
    return new ModWorkerError({
      code: "execution_failed",
      pluginId,
      hookName,
      message: `Unknown modWorker failure in '${pluginId}' (${hookName}).`
    })
  }
  if (err.kind === "ModPromiseStalledError") {
    return new ModPromiseStalledError({
      pluginId,
      hookName,
      drainedMacrotaskTicks: err.drainedMacrotaskTicks ?? 2,
      pendingHostCalls: err.pendingHostCalls ?? 0,
      message: err.message
    })
  }
  if (err.kind === "PostApprovalMutationError") {
    return new PostApprovalMutationError({
      pluginId,
      toolName: toolForMutation,
      mutatedFields: err.mutatedFields ? [...err.mutatedFields] : ["input"],
      message: err.message
    })
  }
  if (
    err.kind === "VmHardeningViolationError" ||
    (typeof err.code === "string" && VALID_HARDENING_CODES.has(err.code))
  ) {
    const code: VmHardeningViolationCode =
      typeof err.code === "string" && VALID_HARDENING_CODES.has(err.code)
        ? (err.code as VmHardeningViolationCode)
        : "intrinsic_mutation_rejected"
    return new VmHardeningViolationError({
      code,
      pluginId,
      hookName,
      message: err.message
    })
  }
  if (err.kind === "RevokedHandleError") {
    const validKind =
      err.handleKind === "fs" || err.handleKind === "kv" || err.handleKind === "http"
        ? err.handleKind
        : "fs"
    const validReason: RevokedHandleReason =
      typeof err.reason === "string" && VALID_REVOKED_REASONS.has(err.reason)
        ? (err.reason as RevokedHandleReason)
        : "scope_closed"
    return new RevokedHandleError({
      handleId: err.handleId ?? "unknown",
      kind: validKind,
      pluginId,
      reason: validReason,
      message: err.message
    })
  }
  if (err.kind === "OpaqueCapabilityError") {
    const validCapCode: OpaqueCapabilityErrorCode =
      typeof err.code === "string" && VALID_OPAQUE_CAP_CODES.has(err.code)
        ? (err.code as OpaqueCapabilityErrorCode)
        : "execution_failed"
    return new OpaqueCapabilityError({
      code: validCapCode,
      ...(err.capabilityKey !== undefined ? { capabilityKey: err.capabilityKey } : {}),
      message: err.message
    })
  }
  if (err.kind === "SyntaxError") {
    return new ModWorkerError({
      code: "syntax_error",
      pluginId,
      hookName,
      message: err.message
    })
  }
  return new ModWorkerError({
    code: "execution_failed",
    pluginId,
    hookName,
    message: err.message
  })
}

interface InternalPluginRecord {
  readonly pluginId: string
  readonly pluginSlotIndex: number
  readonly hookSlotBase: number
  code: string
  committedState: unknown
  tools: ReadonlyArray<ModWorkerRegisteredToolMeta>
  hooks: ReadonlyArray<ModWorkerRegisteredHookMeta>
}

interface PendingReqEntry {
  readonly reqId: number
  readonly pluginId: string
  readonly hookName: string
  readonly handles?: OpaqueHandleTable | undefined
  readonly onBatchToolCall?: ((
    toolKey: string,
    payload: unknown
  ) => Promise<{
    readonly ok: boolean
    readonly value?: unknown
    readonly kind?: string | undefined
    readonly message?: string | undefined
  }>) | undefined
  readonly onBatchCheckpoint?: ((label: string, summaryJson: string) => Promise<void>) | undefined
  readonly resolve: (msg: ModWorkerGuestToHostMessage) => void
  readonly reject: (failure: ModInvocationFailure) => void
}

const runHostCapBoundary = Effect.runPromiseWith(Context.empty())

/**
 * Deterministic QuickJS/compartment fallback adapter used when `workerMode === "compartment_fallback"`.
 */
async function runCompartmentFallbackBatch(
  code: string,
  pluginId: string,
  options?: ModWorkerSupervisorOptions
): Promise<unknown> {
  const ctx = vm.createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false }
  })
  const harden = new vm.Script(
    buildVmCompartmentHardeningBootstrapSource({
      maxProxyDepth: options?.maxProxyDepth,
      maxBindDepth: options?.maxBindDepth,
      stackHeadroomFrames: options?.stackHeadroomFrames
    })
  )
  const hardenedHandles = harden.runInContext(ctx) as {
    readonly rejectDynamicImport: () => Promise<never>
  }
  const timeout = Math.max(20, options?.cpuSliceBudgetMs ?? DEFAULT_SAB_CPU_SLICE_BUDGET_MS)
  let script: vm.Script
  try {
    const safeCode = rewriteDynamicImportExpressions(stripErasableTsIfSupported(code))
    script = new vm.Script(`(async () => {\n"use strict";\n${safeCode}\n})()`, {
      filename: "execute_batch.compartment_fallback.js",
      importModuleDynamically: () => hardenedHandles.rejectDynamicImport()
    })
  } catch (syntaxErr) {
    throw new ModWorkerError({
      code: "syntax_error",
      pluginId,
      hookName: "execute_batch",
      message: syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr)
    })
  }
  try {
    const rawVal = await Promise.resolve(script.runInContext(ctx, { timeout }))
    const sanitized =
      rawVal === undefined
        ? null
        : sanitizeAndFreezeHostCallPayload(rawVal, {
            pluginId,
            hookName: "execute_batch"
          })
    return scrubHostPathsForGuest(sanitized, options?.workspaceRoot)
  } catch (err) {
    if (err instanceof VmHardeningViolationError || err instanceof ModWorkerError) {
      throw err
    }
    const errCode =
      err && typeof err === "object" && typeof (err as { readonly code?: unknown }).code === "string"
        ? (err as { readonly code: string }).code
        : undefined
    const errMsg =
      err && typeof err === "object" && typeof (err as { readonly message?: unknown }).message === "string"
        ? (err as { readonly message: string }).message
        : String(err)
    if (errCode && VALID_HARDENING_CODES.has(errCode)) {
      throw new VmHardeningViolationError({
        code: errCode as VmHardeningViolationCode,
        pluginId,
        hookName: "execute_batch",
        message: errMsg
      })
    }
    throw new ModWorkerError({
      code: "execution_failed",
      pluginId,
      hookName: "execute_batch",
      message: errMsg
    })
  }
}

export function createModWorkerSupervisor(
  options?: ModWorkerSupervisorOptions
): ModWorkerSupervisor {
  const cpuSliceBudgetMs = Math.max(
    20,
    Math.floor(options?.cpuSliceBudgetMs ?? MOD_WORKER_DEFAULT_CPU_SLICE_MS)
  )
  const sampleIntervalMs = Math.max(
    5,
    Math.min(50, Math.floor(options?.sampleIntervalMs ?? MOD_WORKER_DEFAULT_SAMPLE_MS))
  )
  const maxHeapMb = Math.max(
    32,
    Math.floor(options?.maxOldGenerationSizeMb ?? MOD_WORKER_DEFAULT_MAX_HEAP_MB)
  )

  const hostToolMap = new Map<string, ModHostToolCapability>()
  const serializableToolList: Array<{
    readonly key: string
    readonly namespace: string
    readonly name: string
  }> = []
  for (const t of options?.hostTools ?? []) {
    hostToolMap.set(t.key, t)
    serializableToolList.push({
      key: t.key,
      namespace: t.namespace,
      name: t.name
    })
  }

  const workerEvalSource = buildModWorkerThreadEvalSource({
    maxProxyDepth: options?.maxProxyDepth,
    maxBindDepth: options?.maxBindDepth,
    stackHeadroomFrames: options?.stackHeadroomFrames
  })

  const pluginsById = new Map<string, InternalPluginRecord>()
  const pluginIdBySlot = new Map<number, string>()
  const hookNameBySlot = new Map<number, string>()
  const evictedByPluginId = new Map<string, ModEvictionRecord>()
  const pendingReqs = new Map<number, PendingReqEntry>()

  let nextPluginSlot = 0
  let nextHookSlot = 1
  let nextReqId = 1
  let totalRespawns = 0
  let closed = false

  let activeWorker: Worker | null = null
  let activeSab: SabWatchdogBuffer | null = null
  let activeBootPromise: Promise<void> | null = null
  let watchdogAbort: AbortController | null = null
  let handlingHang = false

  const slotResolver: SabWatchdogSlotResolver = {
    resolvePluginId: (slot) => pluginIdBySlot.get(slot) ?? "unknown/plugin",
    resolveHookName: (slot) => hookNameBySlot.get(slot) ?? "unknown_hook"
  }

  const stopWatchdogTimer = (): void => {
    if (watchdogAbort !== null) {
      watchdogAbort.abort()
      watchdogAbort = null
    }
  }

  const handleHostCallFromGuest = async (
    worker: Worker,
    msg: Extract<ModWorkerGuestToHostMessage, { readonly type: "host_call" }>
  ): Promise<void> => {
    const parentReq = pendingReqs.get(msg.reqId)
    const handles = parentReq?.handles ?? options?.defaultHandles

    const replyOk = (val: unknown): void => {
      if (activeWorker !== worker || closed) return
      const scrubbed = scrubHostPathsForGuest(val, options?.workspaceRoot)
      worker.postMessage({
        type: "host_call_reply",
        callId: msg.callId,
        ok: true,
        value: scrubbed
      } satisfies ModWorkerHostToGuestMessage)
    }

    const replyErr = (
      kind: string,
      message: string,
      extra?: Omit<ModWorkerStructuredErrorShape, "kind" | "message">
    ): void => {
      if (activeWorker !== worker || closed) return
      worker.postMessage({
        type: "host_call_reply",
        callId: msg.callId,
        ok: false,
        error: {
          kind,
          ...(extra ?? {}),
          message: scrubHostPathsForGuest(message, options?.workspaceRoot)
        }
      } satisfies ModWorkerHostToGuestMessage)
    }

    const extractStructuredFailureExtra = (
      f: unknown
    ): Omit<ModWorkerStructuredErrorShape, "kind" | "message"> => {
      if (!f || typeof f !== "object") return {}
      const rec = f as Record<string, unknown>
      return {
        ...(typeof rec["code"] === "string" ? { code: rec["code"] } : {}),
        ...(typeof rec["handleId"] === "string" ? { handleId: rec["handleId"] } : {}),
        ...(rec["kind"] === "fs" || rec["kind"] === "kv" || rec["kind"] === "http"
          ? { handleKind: rec["kind"] }
          : {}),
        ...(typeof rec["reason"] === "string" ? { reason: rec["reason"] } : {}),
        ...(typeof rec["capabilityKey"] === "string" ? { capabilityKey: rec["capabilityKey"] } : {})
      }
    }

    try {
      const safePayload = sanitizeAndFreezeHostCallPayload(msg.payload, {
        pluginId: msg.pluginId,
        hookName: msg.target
      })

      if (msg.callKind === "batch_checkpoint") {
        const summaryJson =
          safePayload &&
          typeof safePayload === "object" &&
          !Array.isArray(safePayload) &&
          typeof (safePayload as Record<string, unknown>)["summaryJson"] === "string"
            ? ((safePayload as Record<string, unknown>)["summaryJson"] as string)
            : ""
        if (parentReq?.onBatchCheckpoint) {
          await parentReq.onBatchCheckpoint(msg.target, summaryJson)
        }
        replyOk(null)
        return
      }

      if (msg.callKind === "tool") {
        if (parentReq?.onBatchToolCall) {
          const batchRes = await parentReq.onBatchToolCall(msg.target, safePayload)
          if (!batchRes.ok) {
            replyErr(
              batchRes.kind ?? "ToolExecutionError",
              batchRes.message ?? `Batch tool '${msg.target}' failed.`
            )
            return
          }
          replyOk(batchRes.value)
          return
        }
        const cap = hostToolMap.get(msg.target)
        if (!cap) {
          replyErr("OpaqueCapabilityError", `Unknown host tool capability '${msg.target}'.`, {
            code: "unknown_capability",
            capabilityKey: msg.target
          })
          return
        }
        const exit = await runHostCapBoundary(
          cap.execute(safePayload, msg.pluginId).pipe(Effect.result)
        )
        if (exit._tag === "Failure") {
          const f = exit.failure
          const tag =
            f && typeof f === "object" && "_tag" in f && typeof f._tag === "string"
              ? f._tag
              : "ToolExecutionError"
          const m =
            f && typeof f === "object" && "message" in f && typeof f.message === "string"
              ? f.message
              : String(f)
          replyErr(tag, m, extractStructuredFailureExtra(f))
          return
        }
        replyOk(exit.success)
        return
      }

      if (!handles) {
        const inferredKind: "fs" | "kv" | "http" = msg.callKind.startsWith("handle_kv")
          ? "kv"
          : msg.callKind === "handle_http"
            ? "http"
            : "fs"
        replyErr("RevokedHandleError", "No active OpaqueHandleTable scoped to this invocation.", {
          handleId: msg.target,
          handleKind: inferredKind,
          reason: "unknown_handle"
        })
        return
      }

      const payloadRec =
        safePayload && typeof safePayload === "object" && !Array.isArray(safePayload)
          ? (safePayload as Record<string, unknown>)
          : {}

      let handleEff: Effect.Effect<unknown, RevokedHandleError | OpaqueCapabilityError>
      switch (msg.callKind) {
        case "handle_fs_read":
          handleEff = handles.readFsText(msg.target, msg.pluginId)
          break
        case "handle_fs_write":
          handleEff = handles.writeFsText(
            msg.target,
            typeof payloadRec["content"] === "string" ? payloadRec["content"] : "",
            msg.pluginId
          )
          break
        case "handle_kv_get":
          handleEff = handles.kvGet(
            msg.target,
            typeof payloadRec["key"] === "string" ? payloadRec["key"] : "",
            msg.pluginId
          )
          break
        case "handle_kv_set":
          handleEff = handles.kvSet(
            msg.target,
            typeof payloadRec["key"] === "string" ? payloadRec["key"] : "",
            (payloadRec["value"] ?? null) as Schema.Json,
            msg.pluginId
          )
          break
        case "handle_kv_del":
          handleEff = handles.kvDelete(
            msg.target,
            typeof payloadRec["key"] === "string" ? payloadRec["key"] : "",
            msg.pluginId
          )
          break
        case "handle_http": {
          const rawHeaders = payloadRec["headers"]
          let safeHeaders: Record<string, string> | undefined
          if (rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)) {
            safeHeaders = {}
            for (const [hk, hv] of Object.entries(rawHeaders as Record<string, unknown>)) {
              if (typeof hv === "string") {
                safeHeaders[hk] = hv
              }
            }
          }
          handleEff = handles.httpInvoke(
            msg.target,
            {
              path: typeof payloadRec["path"] === "string" ? payloadRec["path"] : "/",
              ...(typeof payloadRec["method"] === "string"
                ? { method: payloadRec["method"] }
                : {}),
              ...(safeHeaders ? { headers: safeHeaders } : {}),
              ...(typeof payloadRec["body"] === "string" ? { body: payloadRec["body"] } : {})
            },
            msg.pluginId
          )
          break
        }
      }

      const handleExit = await runHostCapBoundary(handleEff.pipe(Effect.result))
      if (handleExit._tag === "Failure") {
        replyErr(
          handleExit.failure._tag,
          handleExit.failure.message,
          extractStructuredFailureExtra(handleExit.failure)
        )
        return
      }
      replyOk(handleExit.success)
    } catch (err) {
      if (err instanceof VmHardeningViolationError) {
        replyErr("VmHardeningViolationError", err.message, { code: err.code })
        return
      }
      replyErr("ModWorkerError", err instanceof Error ? err.message : String(err))
    }
  }

  const sendRawToSpecificWorker = (
    worker: Worker,
    pluginId: string,
    hookName: string,
    buildMsg: (reqId: number) => ModWorkerHostToGuestMessage,
    handles?: OpaqueHandleTable,
    batchHooks?: {
      readonly onBatchToolCall?: PendingReqEntry["onBatchToolCall"]
      readonly onBatchCheckpoint?: PendingReqEntry["onBatchCheckpoint"]
    }
  ): Promise<ModWorkerGuestToHostMessage> => {
    const reqId = nextReqId++
    return runHostCapBoundary(
      Effect.callback<ModWorkerGuestToHostMessage, ModInvocationFailure>((resume) => {
        pendingReqs.set(reqId, {
          reqId,
          pluginId,
          hookName,
          handles,
          ...(batchHooks?.onBatchToolCall ? { onBatchToolCall: batchHooks.onBatchToolCall } : {}),
          ...(batchHooks?.onBatchCheckpoint
            ? { onBatchCheckpoint: batchHooks.onBatchCheckpoint }
            : {}),
          resolve: (msg) => resume(Effect.succeed(msg)),
          reject: (failure) => resume(Effect.fail(failure))
        })
        worker.postMessage(buildMsg(reqId))
      })
    )
  }

  const loadPluginOntoSpecificWorker = async (
    worker: Worker,
    rec: InternalPluginRecord
  ): Promise<void> => {
    hookNameBySlot.set(rec.hookSlotBase, "activate")
    const reply = await sendRawToSpecificWorker(
      worker,
      rec.pluginId,
      "activate",
      (reqId) => ({
        type: "load_plugin",
        reqId,
        pluginId: rec.pluginId,
        pluginSlotIndex: rec.pluginSlotIndex,
        hookSlotBase: rec.hookSlotBase,
        code: rec.code,
        initialState: rec.committedState,
        availableTools: serializableToolList
      })
    )
    if (reply.type !== "plugin_loaded" || !reply.ok) {
      const errObj = reply.type === "plugin_loaded" ? reply.error : undefined
      throw mapGuestErrorToTaggedFailure(rec.pluginId, "activate", "activate", errObj)
    }
    rec.tools = reply.tools ?? []
    rec.hooks = reply.hooks ?? []
    rec.committedState = reply.committedState ?? {}
    for (const t of rec.tools) {
      hookNameBySlot.set(t.hookSlotIndex, t.name)
    }
    for (const h of rec.hooks) {
      hookNameBySlot.set(h.hookSlotIndex, h.stage)
    }
  }

  const triggerHangEvictionAndRespawn = async (blame: SabWatchdogHangBlame): Promise<void> => {
    if (handlingHang || closed) return
    handlingHang = true
    stopWatchdogTimer()

    const wedgedWorker = activeWorker
    activeWorker = null
    activeBootPromise = null

    const evictedAtMs = Date.now()
    const evictionRecord: ModEvictionRecord = {
      pluginId: blame.pluginId,
      reason: "sync_hang",
      blamedHookName: blame.hookName,
      elapsedGuestCpuMs: blame.elapsedGuestCpuMs,
      epochStamp: blame.epochStamp,
      evictedAtMs
    }
    evictedByPluginId.set(blame.pluginId, evictionRecord)
    options?.onPluginEvicted?.(evictionRecord)

    const hangError = new ModHangEvictedError({
      pluginId: blame.pluginId,
      hookName: blame.hookName,
      pluginSlotIndex: blame.pluginSlotIndex,
      hookSlotIndex: blame.hookSlotIndex,
      elapsedGuestCpuMs: blame.elapsedGuestCpuMs,
      epochStamp: blame.epochStamp,
      evictedAtMs,
      message: `Tier-2 mod '${blame.pluginId}' (${blame.hookName}) exceeded synchronous CPU budget (${blame.elapsedGuestCpuMs}ms >= ${cpuSliceBudgetMs}ms) and was evicted.`
    })

    const stranded = Array.from(pendingReqs.values())
    pendingReqs.clear()

    if (wedgedWorker) {
      await wedgedWorker.terminate().catch(() => 0)
    }

    totalRespawns += 1
    handlingHang = false

    if (!closed) {
      // Eagerly respawn clean worker and reload all non-evicted innocent plugins with committed $.state
      // before waking callers so post-eviction calls observe the ready replacement worker immediately.
      await ensureWorkerReady().catch(() => false)
    }

    for (const req of stranded) {
      if (req.pluginId === blame.pluginId) {
        req.reject(hangError)
      } else {
        req.reject(
          new ModWorkerError({
            code: "worker_crashed",
            pluginId: req.pluginId,
            hookName: req.hookName,
            message: `Worker restarted because sibling mod '${blame.pluginId}' hung.`
          })
        )
      }
    }
  }

  const spawnFreshWorker = async (): Promise<Worker> => {
    const sabBuf = createSabWatchdogBuffer()
    activeSab = sabBuf

    const worker = new Worker(workerEvalSource, {
      eval: true,
      env: {},
      resourceLimits: {
        maxOldGenerationSizeMb: maxHeapMb,
        maxYoungGenerationSizeMb: Math.max(16, Math.floor(maxHeapMb / 4))
      },
      workerData: {
        sab: sabBuf.sab,
        maxProxyDepth: options?.maxProxyDepth,
        maxBindDepth: options?.maxBindDepth,
        stackHeadroomFrames: options?.stackHeadroomFrames
      }
    })

    await runHostCapBoundary(
      Effect.callback<void, unknown>((resume) => {
        let booted = false
        const onMsg = (msg: ModWorkerGuestToHostMessage): void => {
          if (!msg || typeof msg !== "object") return
          if (!booted && msg.type === "ready") {
            booted = true
            resume(Effect.void)
            return
          }
          if (msg.type === "host_call") {
            void handleHostCallFromGuest(worker, msg)
            return
          }
          if (msg.type === "plugin_loaded" || msg.type === "invocation_result") {
            const pending = pendingReqs.get(msg.reqId)
            if (pending) {
              pendingReqs.delete(msg.reqId)
              pending.resolve(msg)
            }
          }
        }

        worker.on("message", onMsg)
        worker.on("error", (err) => {
          if (!booted) {
            booted = true
            resume(Effect.fail(err))
            return
          }
          if ((activeWorker === worker || activeWorker === null) && !handlingHang) {
            const stranded = Array.from(pendingReqs.values())
            pendingReqs.clear()
            if (activeWorker === worker) {
              activeWorker = null
              stopWatchdogTimer()
            }
            activeBootPromise = null
            for (const req of stranded) {
              req.reject(
                new ModWorkerError({
                  code: "worker_crashed",
                  pluginId: req.pluginId,
                  hookName: req.hookName,
                  message: err instanceof Error ? err.message : String(err)
                })
              )
            }
          }
        })
      })
    )

    // Restore all innocent (non-evicted) plugins with their last committed JSON $.state snapshot
    // BEFORE publishing `activeWorker` so concurrent callers wait on `activeBootPromise`!
    for (const rec of pluginsById.values()) {
      if (evictedByPluginId.has(rec.pluginId)) {
        continue
      }
      await loadPluginOntoSpecificWorker(worker, rec)
    }

    activeWorker = worker
    stopWatchdogTimer()
    const abortCtrl = new AbortController()
    watchdogAbort = abortCtrl
    void (async () => {
      try {
        for await (const _tick of watchIntervals(sampleIntervalMs, undefined, {
          signal: abortCtrl.signal,
          ref: false
        })) {
          void _tick
          if (closed || handlingHang || activeWorker !== worker || !activeSab) {
            break
          }
          const sample = sabSampleWatchdogState(activeSab.view, slotResolver)
          const verdict = evaluateSabWatchdogSample(sample, cpuSliceBudgetMs)
          if (verdict.hung) {
            sabMarkFaulted(activeSab.view)
            void triggerHangEvictionAndRespawn(verdict.blame)
            break
          }
        }
      } catch (err) {
        if ((err as { readonly name?: unknown })?.name !== "AbortError") {
          stopWatchdogTimer()
        }
      }
    })()

    return worker
  }

  const ensureWorkerReady = (): Promise<Worker> => {
    if (closed) {
      return Promise.reject(
        new ModWorkerError({
          code: "worker_closed",
          message: "modWorker supervisor has been closed."
        })
      )
    }
    if (activeWorker) {
      return Promise.resolve(activeWorker)
    }
    if (!activeBootPromise) {
      activeBootPromise = spawnFreshWorker().then(
        () => {
          activeBootPromise = null
        },
        (err) => {
          activeBootPromise = null
          throw err
        }
      )
    }
    return activeBootPromise.then(() => {
      if (!activeWorker) {
        throw new ModWorkerError({
          code: "worker_crashed",
          message: "modWorker failed to initialize."
        })
      }
      return activeWorker
    })
  }

  const assertNotEvicted = (pluginId: string): void => {
    const evicted = evictedByPluginId.get(pluginId)
    if (evicted) {
      throw new ModQuarantinedError({
        pluginId,
        reason: evicted.reason,
        ...(evicted.blamedHookName !== undefined
          ? { blamedHookName: evicted.blamedHookName }
          : {}),
        evictedAtMs: evicted.evictedAtMs,
        message: `Plugin '${pluginId}' is quarantined for this session (${evicted.reason}).`
      })
    }
  }

  const wrapSupervisorPromise = <A>(
    pluginId: string,
    hookName: string,
    fn: () => Promise<A>
  ): Effect.Effect<A, ModInvocationFailure> =>
    Effect.tryPromise({
      try: fn,
      catch: (err): ModInvocationFailure => {
        if (
          err instanceof ModHangEvictedError ||
          err instanceof ModPromiseStalledError ||
          err instanceof VmHardeningViolationError ||
          err instanceof PostApprovalMutationError ||
          err instanceof ModQuarantinedError ||
          err instanceof RevokedHandleError ||
          err instanceof OpaqueCapabilityError ||
          err instanceof ModWorkerError
        ) {
          return err
        }
        return new ModWorkerError({
          code: "execution_failed",
          pluginId,
          hookName,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  const evalBatchProgramInWorkerEffect: ModWorkerSupervisor["evalBatchProgramInWorkerEffect"] = (
    input
  ) =>
    wrapSupervisorPromise(input.pluginId ?? "batch/anonymous", "execute_batch", async () => {
      const pid = input.pluginId ?? "batch/anonymous"
      assertNotEvicted(pid)
      if (options?.workerMode === "compartment_fallback") {
        const fallbackValue = await runCompartmentFallbackBatch(input.code, pid, options)
        const initialEntries = input.initialStoreEntries ?? []
        input.onLogsAndStore?.([], initialEntries)
        return { value: fallbackValue, logs: [], storeEntries: initialEntries }
      }
      const stripped = rewriteDynamicImportExpressions(stripErasableTsIfSupported(input.code))
      const batchPluginSlot = nextPluginSlot++
      const batchHookSlot = nextHookSlot++
      pluginIdBySlot.set(batchPluginSlot, pid)
      hookNameBySlot.set(batchHookSlot, "execute_batch")
      const combinedTools = input.batchTools ?? serializableToolList
      try {
        const worker = await ensureWorkerReady()
        const reply = await sendRawToSpecificWorker(
          worker,
          pid,
          "execute_batch",
          (reqId) => ({
            type: "eval_batch",
            reqId,
            pluginId: pid,
            pluginSlotIndex: batchPluginSlot,
            hookSlotIndex: batchHookSlot,
            code: stripped,
            availableTools: combinedTools,
            ...(input.initialStoreEntries ? { initialStoreEntries: input.initialStoreEntries } : {}),
            ...(input.maxStoreBytes !== undefined ? { maxStoreBytes: input.maxStoreBytes } : {})
          }),
          input.handles,
          { onBatchToolCall: input.onBatchToolCall, onBatchCheckpoint: input.onBatchCheckpoint }
        )
        if (reply.type === "invocation_result") {
          input.onLogsAndStore?.(
            reply.logs ?? [],
            reply.storeEntries ?? input.initialStoreEntries ?? []
          )
        }
        if (reply.type !== "invocation_result" || !reply.ok) {
          const errObj = reply.type === "invocation_result" ? reply.error : undefined
          throw mapGuestErrorToTaggedFailure(pid, "execute_batch", "execute_batch", errObj)
        }
        return {
          value: scrubHostPathsForGuest(reply.value, options?.workspaceRoot),
          logs: reply.logs ?? [],
          storeEntries: reply.storeEntries ?? input.initialStoreEntries ?? []
        }
      } finally {
        pluginIdBySlot.delete(batchPluginSlot)
        hookNameBySlot.delete(batchHookSlot)
      }
    })

  const invokeModToolInternal = (input: {
    readonly pluginId: string
    readonly toolName: string
    readonly mode: "execute" | "compensate"
    readonly args?: unknown
    readonly forwardResult?: unknown
    readonly compensateMeta?: { readonly stepIndex: number; readonly failureReason: string } | undefined
    readonly handles?: OpaqueHandleTable | undefined
  }): Effect.Effect<unknown, ModInvocationFailure> => {
    const label = input.mode === "compensate" ? `${input.toolName}:compensate` : input.toolName
    return wrapSupervisorPromise(input.pluginId, label, async () => {
      assertNotEvicted(input.pluginId)
      const rec = pluginsById.get(input.pluginId)
      if (!rec) {
        throw new ModWorkerError({
          code: "plugin_not_found",
          pluginId: input.pluginId,
          hookName: input.toolName,
          message: `Plugin '${input.pluginId}' is not registered in modWorker.`
        })
      }
      const toolMeta = rec.tools.find((t) => t.name === input.toolName)
      const hookSlotIndex = toolMeta?.hookSlotIndex ?? rec.hookSlotBase
      hookNameBySlot.set(hookSlotIndex, label)
      const safeArgs = sanitizeAndFreezeHostCallPayload(input.args ?? {}, {
        pluginId: input.pluginId,
        hookName: input.toolName
      })
      const safeForward =
        input.mode === "compensate"
          ? sanitizeAndFreezeHostCallPayload(input.forwardResult ?? null, {
              pluginId: input.pluginId,
              hookName: input.toolName
            })
          : undefined
      const worker = await ensureWorkerReady()
      const reply = await sendRawToSpecificWorker(
        worker,
        input.pluginId,
        label,
        (reqId) => ({
          type: "invoke_tool",
          reqId,
          pluginId: input.pluginId,
          pluginSlotIndex: rec.pluginSlotIndex,
          hookSlotIndex,
          toolName: input.toolName,
          mode: input.mode,
          args: scrubHostPathsForGuest(safeArgs, options?.workspaceRoot),
          ...(input.mode === "compensate"
            ? {
                forwardResult: scrubHostPathsForGuest(safeForward, options?.workspaceRoot),
                compensateMeta: input.compensateMeta
              }
            : {})
        }),
        input.handles
      )
      if (reply.type !== "invocation_result" || !reply.ok) {
        const errObj = reply.type === "invocation_result" ? reply.error : undefined
        throw mapGuestErrorToTaggedFailure(input.pluginId, label, input.toolName, errObj)
      }
      if (reply.committedState !== undefined) {
        rec.committedState = reply.committedState
      }
      return scrubHostPathsForGuest(reply.value, options?.workspaceRoot)
    })
  }

  const invokeModToolEffect: ModWorkerSupervisor["invokeModToolEffect"] = (input) =>
    invokeModToolInternal({ ...input, mode: "execute" })

  return {
    registerModEffect: (input) =>
      wrapSupervisorPromise(input.pluginId, "activate", async () => {
        assertNotEvicted(input.pluginId)
        const strippedCode = rewriteDynamicImportExpressions(stripErasableTsIfSupported(input.code))
        const initialState =
          input.initialState !== undefined
            ? sanitizeAndFreezeHostCallPayload(input.initialState, {
                pluginId: input.pluginId,
                hookName: "initialState"
              })
            : {}

        let rec = pluginsById.get(input.pluginId)
        if (!rec) {
          const pluginSlotIndex = nextPluginSlot++
          const hookSlotBase = nextHookSlot
          nextHookSlot += 64
          pluginIdBySlot.set(pluginSlotIndex, input.pluginId)
          rec = {
            pluginId: input.pluginId,
            pluginSlotIndex,
            hookSlotBase,
            code: strippedCode,
            committedState: initialState,
            tools: [],
            hooks: []
          }
          pluginsById.set(input.pluginId, rec)
        } else {
          rec.code = strippedCode
          rec.committedState = initialState
        }

        const worker = await ensureWorkerReady()
        try {
          await loadPluginOntoSpecificWorker(worker, rec)
        } catch (loadErr) {
          pluginsById.delete(input.pluginId)
          throw loadErr
        }

        return {
          pluginId: rec.pluginId,
          pluginSlotIndex: rec.pluginSlotIndex,
          tools: rec.tools,
          hooks: rec.hooks,
          committedState: structuredClone(rec.committedState)
        }
      }),

    invokeModToolEffect,

    compensateModToolEffect: (input) =>
      invokeModToolInternal({
        pluginId: input.pluginId,
        toolName: input.toolName,
        mode: "compensate",
        args: input.args,
        forwardResult: input.forwardResult,
        compensateMeta: {
          stepIndex: input.stepIndex,
          failureReason: input.failureReason
        },
        handles: input.handles
      }),

    invokeModHooksEffect: (input) =>
      wrapSupervisorPromise(input.pluginId ?? "*", input.stage, async () => {
        const postApproval =
          input.stage === "execute.before" ? (input.postApprovalImmutable ?? true) : false
        const unwrappedRawInput = unwrapPostApprovalProxy(input.event.input ?? {})
        const safeEventInput = sanitizeAndFreezeHostCallPayload(unwrappedRawInput, {
          pluginId: input.pluginId,
          hookName: input.stage
        })
        const scrubbedInput = scrubHostPathsForGuest(safeEventInput, options?.workspaceRoot)

        const targetRecords = input.pluginId
          ? (() => {
              assertNotEvicted(input.pluginId)
              const single = pluginsById.get(input.pluginId)
              return single ? [single] : []
            })()
          : Array.from(pluginsById.values()).filter((r) => !evictedByPluginId.has(r.pluginId))

        for (const rec of targetRecords) {
          const matchingHooks = rec.hooks.filter((h) => h.stage === input.stage)
          for (const hk of matchingHooks) {
            const worker = await ensureWorkerReady()
            const reply = await sendRawToSpecificWorker(
              worker,
              rec.pluginId,
              input.stage,
              (reqId) => ({
                type: "invoke_hook",
                reqId,
                pluginId: rec.pluginId,
                pluginSlotIndex: rec.pluginSlotIndex,
                hookSlotIndex: hk.hookSlotIndex,
                stage: input.stage,
                postApprovalImmutable: postApproval,
                event: {
                  tool: input.event.tool,
                  sessionID: input.event.sessionID,
                  callID: input.event.callID,
                  input: scrubbedInput,
                  ...(input.event.status !== undefined ? { status: input.event.status } : {}),
                  ...(input.event.result !== undefined
                    ? {
                        result: scrubHostPathsForGuest(
                          sanitizeAndFreezeHostCallPayload(
                            unwrapPostApprovalProxy(input.event.result)
                          ),
                          options?.workspaceRoot
                        )
                      }
                    : {}),
                  ...(input.event.error !== undefined
                    ? {
                        error: scrubHostPathsForGuest(
                          sanitizeAndFreezeHostCallPayload(
                            unwrapPostApprovalProxy(input.event.error)
                          ),
                          options?.workspaceRoot
                        )
                      }
                    : {})
                }
              }),
              input.handles
            )

            if (reply.type !== "invocation_result" || !reply.ok) {
              const errObj = reply.type === "invocation_result" ? reply.error : undefined
              throw mapGuestErrorToTaggedFailure(
                rec.pluginId,
                input.stage,
                input.event.tool,
                errObj
              )
            }

            if (postApproval && reply.value !== null && reply.value !== undefined) {
              verifyPostApprovalInputUnchanged(scrubbedInput, reply.value, {
                toolName: input.event.tool,
                pluginId: rec.pluginId
              })
            }

            if (reply.committedState !== undefined) {
              rec.committedState = reply.committedState
            }
          }
        }
      }),

    evalBatchInWorkerEffect: (input) =>
      evalBatchProgramInWorkerEffect(input).pipe(Effect.map((r) => r.value)),

    evalBatchProgramInWorkerEffect,

    probeModIsolationEffect: (pluginId) =>
      wrapSupervisorPromise(pluginId, "probe_env", async () => {
        assertNotEvicted(pluginId)
        const rec = pluginsById.get(pluginId)
        if (!rec) {
          throw new ModWorkerError({
            code: "plugin_not_found",
            pluginId,
            hookName: "probe_env",
            message: `Plugin '${pluginId}' is not registered.`
          })
        }
        const worker = await ensureWorkerReady()
        const reply = await sendRawToSpecificWorker(
          worker,
          pluginId,
          "probe_env",
          (reqId) => ({
            type: "probe_env",
            reqId,
            pluginId,
            pluginSlotIndex: rec.pluginSlotIndex,
            hookSlotIndex: rec.hookSlotBase
          })
        )
        if (reply.type !== "invocation_result" || !reply.ok) {
          throw new ModWorkerError({
            code: "execution_failed",
            pluginId,
            hookName: "probe_env",
            message: "Failed to probe modWorker isolation."
          })
        }
        return reply.value as ModEnvironmentProbeReport
      }),

    smokeInvokeModEffect: (input) =>
      Effect.gen(function* () {
        const emptyExit = yield* Effect.result(
          invokeModToolEffect({
            pluginId: input.pluginId,
            toolName: input.toolName,
            args: {}
          })
        )
        if (emptyExit._tag === "Failure") {
          const f = emptyExit.failure
          const isBenignDomainArgRejection =
            f instanceof ModWorkerError && f.code === "execution_failed"
          if (!isBenignDomainArgRejection) {
            return yield* f
          }
        }
        if (input.smokeArgs !== undefined) {
          yield* invokeModToolEffect({
            pluginId: input.pluginId,
            toolName: input.toolName,
            args: input.smokeArgs
          })
        }
        return {
          emptyArgsClean: true,
          smokeArgsClean: true
        }
      }),

    getPluginCommittedState: (pluginId) => {
      const rec = pluginsById.get(pluginId)
      return rec ? structuredClone(rec.committedState) : undefined
    },

    listEvictedPlugins: () => Array.from(evictedByPluginId.values()),

    isPluginEvicted: (pluginId) => evictedByPluginId.has(pluginId),

    evictPluginEffect: (pluginId, reason = "manual_revocation") =>
      Effect.promise(async () => {
        const record: ModEvictionRecord = {
          pluginId,
          reason,
          evictedAtMs: Date.now()
        }
        evictedByPluginId.set(pluginId, record)
        options?.onPluginEvicted?.(record)
        if (activeWorker && pluginsById.has(pluginId)) {
          const old = activeWorker
          activeWorker = null
          activeBootPromise = null
          stopWatchdogTimer()
          await old.terminate().catch(() => 0)
          totalRespawns += 1
          if (!closed) {
            await ensureWorkerReady()
          }
        }
        return record
      }),

    respawnCount: () => totalRespawns,

    closeEffect: Effect.promise(async () => {
      if (closed) return
      closed = true
      stopWatchdogTimer()
      const w = activeWorker
      activeWorker = null
      activeBootPromise = null
      const stranded = Array.from(pendingReqs.values())
      pendingReqs.clear()
      for (const req of stranded) {
        req.reject(
          new ModWorkerError({
            code: "worker_closed",
            pluginId: req.pluginId,
            hookName: req.hookName,
            message: "modWorker closed."
          })
        )
      }
      if (w) {
        await w.terminate().catch(() => 0)
      }
    })
  }
}

export class ModWorkerHost extends Context.Service<ModWorkerHost, ModWorkerSupervisor>()(
  "@openagentsinc/agent/plugin/ModWorkerHost"
) {}

export const makeModWorkerSupervisorEffect = (
  options?: ModWorkerSupervisorOptions
): Effect.Effect<ModWorkerSupervisor, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => createModWorkerSupervisor(options)),
    (sup) => sup.closeEffect
  )

export const makeModWorkerHostLayer = (
  options?: ModWorkerSupervisorOptions
): Layer.Layer<ModWorkerHost> => Layer.effect(ModWorkerHost, makeModWorkerSupervisorEffect(options))
