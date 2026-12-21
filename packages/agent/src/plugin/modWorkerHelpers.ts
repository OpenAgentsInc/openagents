// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 modWorker error & compartment helpers)
import nodeModule from "node:module"
import vm from "node:vm"
import { type Effect, Schema } from "effect"
import type {
  ModWorkerGuestToHostMessage,
  ModWorkerRegisteredHookMeta,
  ModWorkerRegisteredToolMeta,
  ModWorkerStructuredErrorShape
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
import { DEFAULT_SAB_CPU_SLICE_BUDGET_MS, ModHangEvictedError } from "./sabHangWatchdog.ts"
import {
  buildVmCompartmentHardeningBootstrapSource,
  ModPromiseStalledError,
  PostApprovalMutationError,
  rewriteDynamicImportExpressions,
  sanitizeAndFreezeHostCallPayload,
  VM_HARDENING_VIOLATION_CODES,
  VmHardeningViolationError,
  type VmHardeningViolationCode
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
  readonly execute: (args: unknown, callerPluginId: string) => Effect.Effect<unknown, unknown>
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

export interface InternalPluginRecord {
  readonly pluginId: string
  readonly pluginSlotIndex: number
  readonly hookSlotBase: number
  code: string
  committedState: unknown
  tools: ReadonlyArray<ModWorkerRegisteredToolMeta>
  hooks: ReadonlyArray<ModWorkerRegisteredHookMeta>
}

export interface PendingReqEntry {
  readonly reqId: number
  readonly pluginId: string
  readonly hookName: string
  readonly worker?: import("node:worker_threads").Worker | undefined
  readonly handles?: OpaqueHandleTable | undefined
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
  readonly resolve: (msg: ModWorkerGuestToHostMessage) => void
  readonly reject: (failure: ModInvocationFailure) => void
}

type StripTsFn = (code: string, opts?: { readonly mode?: "strip" }) => string

export function stripErasableTsIfSupported(rawCode: string): string {
  const candidate = (nodeModule as unknown as { readonly stripTypeScriptTypes?: unknown })
    .stripTypeScriptTypes
  if (typeof candidate !== "function") {
    return rawCode
  }
  try {
    return (candidate as StripTsFn)(rawCode, { mode: "strip" })
  } catch {
    return rawCode
  }
}

const VALID_HARDENING_CODES = new Set<string>(VM_HARDENING_VIOLATION_CODES)
const VALID_REVOKED_REASONS = new Set<string>(REVOKED_HANDLE_REASONS)
const VALID_OPAQUE_CAP_CODES = new Set<string>(OPAQUE_CAPABILITY_ERROR_CODES)

export function normalizeSupervisorFailure(
  pluginId: string,
  hookName: string,
  err: unknown
): ModInvocationFailure {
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

export function mapGuestErrorToTaggedFailure(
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

export async function runCompartmentFallbackBatch(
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
      err &&
      typeof err === "object" &&
      typeof (err as { readonly code?: unknown }).code === "string"
        ? (err as { readonly code: string }).code
        : undefined
    const errMsg =
      err &&
      typeof err === "object" &&
      typeof (err as { readonly message?: unknown }).message === "string"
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
