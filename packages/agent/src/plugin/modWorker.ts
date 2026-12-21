// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 out-of-main-thread modWorker supervisor, <250ms SAB 3-tier hang blame/respawn & innocent $.state preservation)
import { setInterval as watchIntervals } from "node:timers/promises"
import { Worker } from "node:worker_threads"
import { Context, Effect, Layer, type Schema, type Scope } from "effect"
import { makeDeferredPromise } from "../sovereign/asyncRuntime.ts"
import {
  buildModWorkerThreadEvalSource,
  type ModWorkerGuestToHostMessage,
  type ModWorkerHostToGuestMessage,
  type ModWorkerStructuredErrorShape
} from "./modWorkerEntry.ts"
import {
  mapGuestErrorToTaggedFailure,
  MOD_WORKER_DEFAULT_CPU_SLICE_MS,
  MOD_WORKER_DEFAULT_MAX_HEAP_MB,
  MOD_WORKER_DEFAULT_SAMPLE_MS,
  ModQuarantinedError,
  ModWorkerError,
  normalizeSupervisorFailure,
  runCompartmentFallbackBatch,
  stripErasableTsIfSupported,
  type InternalPluginRecord,
  type ModEnvironmentProbeReport,
  type ModEvictionRecord,
  type ModHostToolCapability,
  type ModInvocationFailure,
  type ModWorkerSupervisorOptions,
  type PendingReqEntry,
  type RegisteredModSnapshot
} from "./modWorkerHelpers.ts"
import {
  type OpaqueCapabilityError,
  type RevokedHandleError,
  scrubHostPathsForGuest,
  type OpaqueHandleTable
} from "./opaqueHandles.ts"
import {
  createSabWatchdogBuffer,
  evaluateSabWatchdogSample,
  ModHangEvictedError,
  sabMarkFaulted,
  sabSampleWatchdogState,
  type SabWatchdogBuffer,
  type SabWatchdogHangBlame,
  type SabWatchdogSlotResolver
} from "./sabHangWatchdog.ts"
import {
  rewriteDynamicImportExpressions,
  sanitizeAndFreezeHostCallPayload,
  unwrapPostApprovalProxy,
  verifyPostApprovalInputUnchanged,
  VmHardeningViolationError
} from "./vmHardening.ts"

export {
  MOD_WORKER_DEFAULT_CPU_SLICE_MS,
  MOD_WORKER_DEFAULT_MAX_HEAP_MB,
  MOD_WORKER_DEFAULT_SAMPLE_MS,
  ModQuarantinedError,
  ModWorkerError,
  type ModEnvironmentProbeReport,
  type ModEvictionRecord,
  type ModHostToolCapability,
  type ModInvocationFailure,
  type ModWorkerSupervisorOptions,
  type RegisteredModSnapshot
}

export interface ModWorkerRegisterInput {
  readonly pluginId: string
  readonly code: string
  readonly initialState?: unknown
}

export interface ModWorkerInvokeToolInput {
  readonly pluginId: string
  readonly toolName: string
  readonly args?: unknown
  readonly handles?: OpaqueHandleTable | undefined
}

export interface ModWorkerCompensateToolInput {
  readonly pluginId: string
  readonly toolName: string
  readonly args: unknown
  readonly forwardResult: unknown
  readonly stepIndex: number
  readonly failureReason: string
  readonly handles?: OpaqueHandleTable | undefined
}

export interface ModWorkerInvokeHooksInput {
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
}

export interface ModWorkerEvalBatchInput {
  readonly code: string
  readonly pluginId?: string | undefined
  readonly handles?: OpaqueHandleTable | undefined
}

export interface ModWorkerEvalBatchProgramInput {
  readonly code: string
  readonly pluginId?: string | undefined
  readonly handles?: OpaqueHandleTable | undefined
  readonly batchTools?:
    | ReadonlyArray<{
        readonly key: string
        readonly namespace: string
        readonly name: string
        readonly description?: string | undefined
      }>
    | undefined
  readonly initialStoreEntries?: ReadonlyArray<readonly [string, string]> | undefined
  readonly maxStoreBytes?: number | undefined
  readonly onBatchToolCall?:
    | ((
        toolKey: string,
        payload: unknown
      ) => Promise<{
        readonly ok: boolean
        readonly value?: unknown
        readonly kind?: string | undefined
        readonly message?: string | undefined
      }>)
    | undefined
  readonly onBatchCheckpoint?: ((label: string, summaryJson: string) => Promise<void>) | undefined
  readonly onLogsAndStore?:
    | ((
        logs: ReadonlyArray<string>,
        storeEntries: ReadonlyArray<readonly [string, string]>
      ) => void)
    | undefined
}

export interface ModWorkerEvalBatchProgramOutput {
  readonly value: unknown
  readonly logs: ReadonlyArray<string>
  readonly storeEntries: ReadonlyArray<readonly [string, string]>
}

export interface ModWorkerSmokeInvokeInput {
  readonly pluginId: string
  readonly toolName: string
  readonly smokeArgs?: unknown
}

export interface ModWorkerSmokeInvokeOutput {
  readonly emptyArgsClean: boolean
  readonly smokeArgsClean: boolean
}

export interface ModWorkerSupervisor {
  readonly registerMod: (input: ModWorkerRegisterInput) => Promise<RegisteredModSnapshot>
  readonly registerModEffect: (
    input: ModWorkerRegisterInput
  ) => Effect.Effect<RegisteredModSnapshot, ModInvocationFailure>
  readonly invokeModTool: (input: ModWorkerInvokeToolInput) => Promise<unknown>
  readonly invokeModToolEffect: (
    input: ModWorkerInvokeToolInput
  ) => Effect.Effect<unknown, ModInvocationFailure>
  readonly compensateModTool: (input: ModWorkerCompensateToolInput) => Promise<unknown>
  readonly compensateModToolEffect: (
    input: ModWorkerCompensateToolInput
  ) => Effect.Effect<unknown, ModInvocationFailure>
  readonly invokeModHooks: (input: ModWorkerInvokeHooksInput) => Promise<void>
  readonly invokeModHooksEffect: (
    input: ModWorkerInvokeHooksInput
  ) => Effect.Effect<void, ModInvocationFailure>
  readonly evalBatchInWorker: (input: ModWorkerEvalBatchInput) => Promise<unknown>
  readonly evalBatchInWorkerEffect: (
    input: ModWorkerEvalBatchInput
  ) => Effect.Effect<unknown, ModInvocationFailure>
  readonly evalBatchProgramInWorker: (
    input: ModWorkerEvalBatchProgramInput
  ) => Promise<ModWorkerEvalBatchProgramOutput>
  readonly evalBatchProgramInWorkerEffect: (
    input: ModWorkerEvalBatchProgramInput
  ) => Effect.Effect<ModWorkerEvalBatchProgramOutput, ModInvocationFailure>
  readonly probeModIsolation: (pluginId: string) => Promise<ModEnvironmentProbeReport>
  readonly probeModIsolationEffect: (
    pluginId: string
  ) => Effect.Effect<ModEnvironmentProbeReport, ModInvocationFailure>
  readonly smokeInvokeMod: (input: ModWorkerSmokeInvokeInput) => Promise<ModWorkerSmokeInvokeOutput>
  readonly smokeInvokeModEffect: (
    input: ModWorkerSmokeInvokeInput
  ) => Effect.Effect<ModWorkerSmokeInvokeOutput, ModInvocationFailure>
  readonly getPluginCommittedState: (pluginId: string) => unknown
  readonly listEvictedPlugins: () => ReadonlyArray<ModEvictionRecord>
  readonly isPluginEvicted: (pluginId: string) => boolean
  readonly evictPlugin: (
    pluginId: string,
    reason?: "manual_revocation" | "security_violation"
  ) => Promise<ModEvictionRecord>
  readonly evictPluginEffect: (
    pluginId: string,
    reason?: "manual_revocation" | "security_violation"
  ) => Effect.Effect<ModEvictionRecord, ModInvocationFailure>
  readonly mintFsHandle: (
    handles: OpaqueHandleTable,
    spec: Parameters<OpaqueHandleTable["mintFsHandle"]>[0]
  ) => Promise<Effect.Success<ReturnType<OpaqueHandleTable["mintFsHandle"]>>>
  readonly respawnCount: () => number
  readonly close: () => Promise<void>
  readonly closeEffect: Effect.Effect<void>
}

const runHostCapBoundary = Effect.runPromiseWith(Context.empty())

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
  const inFlightBootWorkers = new Set<Worker>()

  const getEvictionRecord = (pluginId: string): ModEvictionRecord | undefined => {
    const direct = evictedByPluginId.get(pluginId)
    if (direct) return direct
    const hashIdx = pluginId.indexOf("#")
    return hashIdx > 0 ? evictedByPluginId.get(pluginId.slice(0, hashIdx)) : undefined
  }

  const rejectStrandedWorkerRequests = (
    targetWorker: Worker,
    buildFailure: (req: PendingReqEntry) => ModInvocationFailure
  ): void => {
    const matching: Array<PendingReqEntry> = []
    for (const [reqId, entry] of pendingReqs.entries()) {
      if (!entry.worker || entry.worker === targetWorker) {
        pendingReqs.delete(reqId)
        matching.push(entry)
      }
    }
    for (const req of matching) {
      req.reject(buildFailure(req))
    }
  }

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
              ...(typeof payloadRec["method"] === "string" ? { method: payloadRec["method"] } : {}),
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
    const { promise, resolve, reject } = makeDeferredPromise<ModWorkerGuestToHostMessage>()
    pendingReqs.set(reqId, {
      reqId,
      pluginId,
      hookName,
      worker,
      handles,
      ...(batchHooks?.onBatchToolCall ? { onBatchToolCall: batchHooks.onBatchToolCall } : {}),
      ...(batchHooks?.onBatchCheckpoint ? { onBatchCheckpoint: batchHooks.onBatchCheckpoint } : {}),
      resolve,
      reject
    })
    worker.postMessage(buildMsg(reqId))
    return promise
  }

  const loadPluginOntoSpecificWorker = async (
    worker: Worker,
    rec: InternalPluginRecord
  ): Promise<void> => {
    hookNameBySlot.set(rec.hookSlotBase, "activate")
    const reply = await sendRawToSpecificWorker(worker, rec.pluginId, "activate", (reqId) => ({
      type: "load_plugin",
      reqId,
      pluginId: rec.pluginId,
      pluginSlotIndex: rec.pluginSlotIndex,
      hookSlotBase: rec.hookSlotBase,
      code: rec.code,
      initialState: rec.committedState,
      availableTools: serializableToolList
    }))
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
    if (closed) {
      throw new ModWorkerError({
        code: "worker_closed",
        message: "modWorker supervisor has been closed."
      })
    }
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
    inFlightBootWorkers.add(worker)

    const bootGate = makeDeferredPromise<void>()
    let booted = false
    const onMsg = (msg: ModWorkerGuestToHostMessage): void => {
      if (!msg || typeof msg !== "object") return
      if (!booted && msg.type === "ready") {
        booted = true
        bootGate.resolve()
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
        bootGate.reject(err)
        return
      }
      if ((activeWorker === worker || activeWorker === null) && !handlingHang) {
        if (activeWorker === worker) {
          activeWorker = null
          stopWatchdogTimer()
        }
        activeBootPromise = null
        rejectStrandedWorkerRequests(
          worker,
          (req) =>
            new ModWorkerError({
              code: "worker_crashed",
              pluginId: req.pluginId,
              hookName: req.hookName,
              message: err instanceof Error ? err.message : String(err)
            })
        )
      }
    })
    worker.once("exit", (exitCode) => {
      inFlightBootWorkers.delete(worker)
      if (!booted) {
        booted = true
        bootGate.reject(
          new ModWorkerError({
            code: closed ? "worker_closed" : "worker_crashed",
            message: closed
              ? "modWorker closed."
              : `modWorker exited during boot (code ${exitCode}).`
          })
        )
        return
      }
      if (activeWorker === worker && !handlingHang) {
        activeWorker = null
        stopWatchdogTimer()
        activeBootPromise = null
      }
      if (!handlingHang) {
        rejectStrandedWorkerRequests(worker, (req) =>
          closed
            ? new ModWorkerError({
                code: "worker_closed",
                pluginId: req.pluginId,
                hookName: req.hookName,
                message: "modWorker closed."
              })
            : new ModWorkerError({
                code: "worker_crashed",
                pluginId: req.pluginId,
                hookName: req.hookName,
                message: `modWorker exited (code ${exitCode}).`
              })
        )
      }
    })

    try {
      await bootGate.promise
      if (closed) {
        await worker.terminate().catch(() => 0)
        throw new ModWorkerError({
          code: "worker_closed",
          message: "modWorker supervisor has been closed."
        })
      }

      for (const rec of pluginsById.values()) {
        if (closed) {
          await worker.terminate().catch(() => 0)
          throw new ModWorkerError({
            code: "worker_closed",
            message: "modWorker supervisor has been closed."
          })
        }
        if (getEvictionRecord(rec.pluginId)) {
          continue
        }
        await loadPluginOntoSpecificWorker(worker, rec)
      }

      if (closed) {
        await worker.terminate().catch(() => 0)
        throw new ModWorkerError({
          code: "worker_closed",
          message: "modWorker supervisor has been closed."
        })
      }
    } finally {
      inFlightBootWorkers.delete(worker)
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
      if (closed) {
        throw new ModWorkerError({
          code: "worker_closed",
          message: "modWorker supervisor has been closed."
        })
      }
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
    const evicted = getEvictionRecord(pluginId)
    if (evicted) {
      throw new ModQuarantinedError({
        pluginId,
        reason: evicted.reason,
        ...(evicted.blamedHookName !== undefined ? { blamedHookName: evicted.blamedHookName } : {}),
        evictedAtMs: evicted.evictedAtMs,
        message: `Plugin '${pluginId}' is quarantined for this session (${evicted.reason}).`
      })
    }
  }

  const runNormalizedAsync = async <A>(
    pluginId: string,
    hookName: string,
    fn: () => Promise<A>
  ): Promise<A> => {
    try {
      return await fn()
    } catch (err) {
      throw normalizeSupervisorFailure(pluginId, hookName, err)
    }
  }

  const wrapSupervisorPromise = <A>(
    pluginId: string,
    hookName: string,
    fn: () => Promise<A>
  ): Effect.Effect<A, ModInvocationFailure> =>
    Effect.tryPromise({
      try: fn,
      catch: (err) => normalizeSupervisorFailure(pluginId, hookName, err)
    })

  const evalBatchProgramInWorker = (
    input: ModWorkerEvalBatchProgramInput
  ): Promise<ModWorkerEvalBatchProgramOutput> => {
    const pid = input.pluginId ?? "batch/anonymous"
    return runNormalizedAsync(pid, "execute_batch", async () => {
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
            ...(input.initialStoreEntries
              ? { initialStoreEntries: input.initialStoreEntries }
              : {}),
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
  }

  const invokeModToolInternalPromise = (input: {
    readonly pluginId: string
    readonly toolName: string
    readonly mode: "execute" | "compensate"
    readonly args?: unknown
    readonly forwardResult?: unknown
    readonly compensateMeta?:
      | { readonly stepIndex: number; readonly failureReason: string }
      | undefined
    readonly handles?: OpaqueHandleTable | undefined
  }): Promise<unknown> => {
    const label = input.mode === "compensate" ? `${input.toolName}:compensate` : input.toolName
    return runNormalizedAsync(input.pluginId, label, async () => {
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

  const registerMod = (input: ModWorkerRegisterInput): Promise<RegisteredModSnapshot> =>
    runNormalizedAsync(input.pluginId, "activate", async () => {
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
    })

  const invokeModTool = (input: ModWorkerInvokeToolInput): Promise<unknown> =>
    invokeModToolInternalPromise({ ...input, mode: "execute" })

  const compensateModTool = (input: ModWorkerCompensateToolInput): Promise<unknown> =>
    invokeModToolInternalPromise({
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
    })

  const invokeModHooks = (input: ModWorkerInvokeHooksInput): Promise<void> =>
    runNormalizedAsync(input.pluginId ?? "*", input.stage, async () => {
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
            if (single) return [single]
            return Array.from(pluginsById.values()).filter(
              (r) => r.pluginId.startsWith(`${input.pluginId}#`) && !getEvictionRecord(r.pluginId)
            )
          })()
        : Array.from(pluginsById.values()).filter((r) => !getEvictionRecord(r.pluginId))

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
            throw mapGuestErrorToTaggedFailure(rec.pluginId, input.stage, input.event.tool, errObj)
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
    })

  const probeModIsolation = (pluginId: string): Promise<ModEnvironmentProbeReport> =>
    runNormalizedAsync(pluginId, "probe_env", async () => {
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
      const reply = await sendRawToSpecificWorker(worker, pluginId, "probe_env", (reqId) => ({
        type: "probe_env",
        reqId,
        pluginId,
        pluginSlotIndex: rec.pluginSlotIndex,
        hookSlotIndex: rec.hookSlotBase
      }))
      if (reply.type !== "invocation_result" || !reply.ok) {
        throw new ModWorkerError({
          code: "execution_failed",
          pluginId,
          hookName: "probe_env",
          message: "Failed to probe modWorker isolation."
        })
      }
      return reply.value as ModEnvironmentProbeReport
    })

  const smokeInvokeMod = async (
    input: ModWorkerSmokeInvokeInput
  ): Promise<ModWorkerSmokeInvokeOutput> => {
    try {
      await invokeModTool({
        pluginId: input.pluginId,
        toolName: input.toolName,
        args: {}
      })
    } catch (f) {
      const isBenignDomainArgRejection =
        f instanceof ModWorkerError && f.code === "execution_failed"
      if (!isBenignDomainArgRejection) {
        throw f
      }
    }
    if (input.smokeArgs !== undefined) {
      await invokeModTool({
        pluginId: input.pluginId,
        toolName: input.toolName,
        args: input.smokeArgs
      })
    }
    return {
      emptyArgsClean: true,
      smokeArgsClean: true
    }
  }

  const evictPlugin = async (
    pluginId: string,
    reason: "manual_revocation" | "security_violation" = "manual_revocation"
  ): Promise<ModEvictionRecord> => {
    const evictedAtMs = Date.now()
    const record: ModEvictionRecord = {
      pluginId,
      reason,
      evictedAtMs
    }
    evictedByPluginId.set(pluginId, record)
    let matchedRegistered = pluginsById.has(pluginId)
    for (const regKey of pluginsById.keys()) {
      if (regKey.startsWith(`${pluginId}#`)) {
        matchedRegistered = true
        evictedByPluginId.set(regKey, {
          pluginId: regKey,
          reason,
          evictedAtMs
        })
      }
    }
    options?.onPluginEvicted?.(record)
    if (closed) {
      return record
    }
    if (activeWorker && matchedRegistered) {
      const old = activeWorker
      activeWorker = null
      activeBootPromise = null
      stopWatchdogTimer()
      rejectStrandedWorkerRequests(old, (req) =>
        req.pluginId === pluginId || req.pluginId.startsWith(`${pluginId}#`)
          ? new ModQuarantinedError({
              pluginId: req.pluginId,
              reason,
              evictedAtMs,
              message: `Plugin '${req.pluginId}' was evicted while '${req.hookName}' was in flight (${reason}).`
            })
          : new ModWorkerError({
              code: "worker_crashed",
              pluginId: req.pluginId,
              hookName: req.hookName,
              message: `Worker restarted because sibling plugin '${pluginId}' was evicted.`
            })
      )
      await old.terminate().catch(() => 0)
      totalRespawns += 1
      if (!closed) {
        await ensureWorkerReady().catch((err) => {
          if (closed || (err instanceof ModWorkerError && err.code === "worker_closed")) {
            return
          }
          throw err
        })
      }
    }
    return record
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    stopWatchdogTimer()
    const w = activeWorker
    const booting = Array.from(inFlightBootWorkers)
    inFlightBootWorkers.clear()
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
    for (const bw of booting) {
      if (bw !== w) {
        await bw.terminate().catch(() => 0)
      }
    }
  }

  return {
    registerMod,
    registerModEffect: (input) =>
      wrapSupervisorPromise(input.pluginId, "activate", () => registerMod(input)),
    invokeModTool,
    invokeModToolEffect: (input) =>
      wrapSupervisorPromise(input.pluginId, input.toolName, () => invokeModTool(input)),
    compensateModTool,
    compensateModToolEffect: (input) =>
      wrapSupervisorPromise(input.pluginId, `${input.toolName}:compensate`, () =>
        compensateModTool(input)
      ),
    invokeModHooks,
    invokeModHooksEffect: (input) =>
      wrapSupervisorPromise(input.pluginId ?? "*", input.stage, () => invokeModHooks(input)),
    evalBatchInWorker: (input) => evalBatchProgramInWorker(input).then((r) => r.value),
    evalBatchInWorkerEffect: (input) =>
      wrapSupervisorPromise(input.pluginId ?? "batch/anonymous", "execute_batch", () =>
        evalBatchProgramInWorker(input).then((r) => r.value)
      ),
    evalBatchProgramInWorker,
    evalBatchProgramInWorkerEffect: (input) =>
      wrapSupervisorPromise(input.pluginId ?? "batch/anonymous", "execute_batch", () =>
        evalBatchProgramInWorker(input)
      ),
    probeModIsolation,
    probeModIsolationEffect: (pluginId) =>
      wrapSupervisorPromise(pluginId, "probe_env", () => probeModIsolation(pluginId)),
    smokeInvokeMod,
    smokeInvokeModEffect: (input) =>
      wrapSupervisorPromise(input.pluginId, input.toolName, () => smokeInvokeMod(input)),
    getPluginCommittedState: (pluginId) => {
      const rec = pluginsById.get(pluginId)
      return rec ? structuredClone(rec.committedState) : undefined
    },
    listEvictedPlugins: () => Array.from(evictedByPluginId.values()),
    isPluginEvicted: (pluginId) => Boolean(getEvictionRecord(pluginId)),
    evictPlugin,
    evictPluginEffect: (pluginId, reason) =>
      wrapSupervisorPromise(pluginId, "evict", () => evictPlugin(pluginId, reason)),
    mintFsHandle: (handles, spec) => runHostCapBoundary(handles.mintFsHandle(spec)),
    respawnCount: () => totalRespawns,
    close,
    closeEffect: Effect.promise(() => close())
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
