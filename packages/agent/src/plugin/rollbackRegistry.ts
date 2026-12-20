// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — PLG-03 #14930 RollbackToolRegistry LIFO compensation & code.checkpoint byte-identical workspace snapshots)
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import path from "node:path"
import { Cause, Context, Effect, Exit, Schema } from "effect"

export const MAX_CHECKPOINT_SNAPSHOT_FILES = 2_048 as const
export const MAX_CHECKPOINT_FILE_BYTES = 4 * 1024 * 1024 // 4 MiB per file

const CHECKPOINT_SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "build",
  ".turbo",
  ".next",
  "coverage",
  "target"
])

export class RollbackRegistryError extends Schema.TaggedError<RollbackRegistryError>()(
  "RollbackRegistryError",
  {
    code: Schema.Literals([
      "duplicate_tool",
      "unknown_tool",
      "checkpoint_failed",
      "restore_failed",
      "forward_execution_failed",
      "roundtrip_mismatch"
    ]),
    toolKey: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface RollbackCompensationContext {
  readonly stepIndex: number
  readonly toolKey: string
  readonly failureReason: string
  readonly sessionId?: string | undefined
  readonly cwd?: string | undefined
}

export type ToolCompensateFn<A = unknown, R = unknown> = (
  args: A,
  forwardResult: R,
  ctx: RollbackCompensationContext
) => Effect.Effect<void, unknown>

export interface RollbackToolRegistration<A = any, R = any> {
  readonly name: string
  readonly namespace?: string | undefined
  readonly toolKey?: string | undefined
  readonly readOnly?: boolean | undefined
  readonly execute: (args: A) => Effect.Effect<R, unknown>
  readonly compensate?: ToolCompensateFn<A, R> | undefined
}

export interface CompensatedCallRecord {
  readonly stepIndex: number
  readonly toolKey: string
  readonly status: "compensated" | "compensate_failed"
  readonly error?: string | undefined
}

export interface UnrollableStepRecord {
  readonly stepIndex: number
  readonly toolKey: string
  readonly reason: "no_compensate_handler" | "compensate_failed"
  readonly error?: string | undefined
}

export interface RollbackReport {
  readonly triggeredByStep: number
  readonly triggerReason: string
  readonly checkpointId?: string | undefined
  readonly restoredFiles: ReadonlyArray<string>
  readonly compensatedCalls: ReadonlyArray<CompensatedCallRecord>
  readonly unrollableSteps: ReadonlyArray<UnrollableStepRecord>
}

interface SnapshotFileEntry {
  readonly relPath: string
  readonly bytes: Uint8Array
  readonly mode: number
  readonly sha256: string
}

export interface WorkspaceCheckpointSnapshot {
  readonly checkpointId: string
  readonly label: string
  readonly workspaceDir: string
  readonly capturedAtMs: number
  readonly treeDigest: string
  readonly files: ReadonlyMap<string, SnapshotFileEntry>
}

function computeFileSha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

function computeTreeDigest(files: ReadonlyMap<string, SnapshotFileEntry>): string {
  const hash = crypto.createHash("sha256")
  const sortedKeys = Array.from(files.keys()).sort()
  for (const rel of sortedKeys) {
    const entry = files.get(rel)!
    hash.update(`${rel}\0${entry.mode}\0${entry.sha256}\n`, "utf8")
  }
  return hash.digest("hex")
}

async function walkWorkspaceFilesAsync(
  rootDir: string,
  currentDir: string,
  out: Map<string, SnapshotFileEntry>
): Promise<void> {
  if (out.size >= MAX_CHECKPOINT_SNAPSHOT_FILES) {
    return
  }
  const dirents = await fsp.readdir(currentDir, { withFileTypes: true })
  dirents.sort((a, b) => a.name.localeCompare(b.name))
  for (const d of dirents) {
    if (out.size >= MAX_CHECKPOINT_SNAPSHOT_FILES) {
      return
    }
    if (d.isDirectory()) {
      if (CHECKPOINT_SKIP_DIRS.has(d.name)) {
        continue
      }
      await walkWorkspaceFilesAsync(rootDir, path.join(currentDir, d.name), out)
      continue
    }
    if (!d.isFile()) {
      continue
    }
    const fullPath = path.join(currentDir, d.name)
    const stat = await fsp.lstat(fullPath)
    if (!stat.isFile() || stat.size > MAX_CHECKPOINT_FILE_BYTES) {
      continue
    }
    const buf = await fsp.readFile(fullPath)
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/")
    out.set(relPath, {
      relPath,
      bytes: new Uint8Array(bytes),
      mode: stat.mode & 0o777,
      sha256: computeFileSha256(bytes)
    })
  }
}

/**
 * Captures a content-addressed workspace file snapshot (`code.checkpoint` semantics)
 * using purely non-blocking `node:fs/promises` I/O.
 */
export const captureWorkspaceCheckpointEffect = (
  workspaceDir: string,
  label = "batch-pre"
): Effect.Effect<WorkspaceCheckpointSnapshot, RollbackRegistryError> =>
  Effect.tryPromise({
    try: async () => {
      const cleanRoot = path.resolve(workspaceDir)
      const files = new Map<string, SnapshotFileEntry>()
      await walkWorkspaceFilesAsync(cleanRoot, cleanRoot, files)
      const treeDigest = computeTreeDigest(files)
      const checkpointId = `cp_${crypto.randomBytes(8).toString("hex")}`
      return {
        checkpointId,
        label,
        workspaceDir: cleanRoot,
        capturedAtMs: Date.now(),
        treeDigest,
        files
      }
    },
    catch: (err) =>
      new RollbackRegistryError({
        code: "checkpoint_failed",
        message: `Failed to capture workspace checkpoint: ${err instanceof Error ? err.message : String(err)}`
      })
  })

/**
 * Restores a workspace directory back to `snapshot` byte-for-byte (reverting modified files,
 * recreating deleted files, and removing newly created files), returning sorted relative paths
 * of all restored/cleaned files.
 */
export const restoreWorkspaceCheckpointEffect = (
  snapshot: WorkspaceCheckpointSnapshot
): Effect.Effect<ReadonlyArray<string>, RollbackRegistryError> =>
  Effect.tryPromise({
    try: async () => {
      const currentFiles = new Map<string, SnapshotFileEntry>()
      await walkWorkspaceFilesAsync(snapshot.workspaceDir, snapshot.workspaceDir, currentFiles)
      const restored: Array<string> = []

      // 1. Remove files created after the checkpoint was captured.
      for (const relPath of currentFiles.keys()) {
        if (!snapshot.files.has(relPath)) {
          const targetFull = path.resolve(snapshot.workspaceDir, relPath)
          await fsp.rm(targetFull, { force: true })
          restored.push(relPath)
        }
      }

      // 2. Restore modified or deleted files byte-for-byte.
      for (const [relPath, orig] of snapshot.files.entries()) {
        const cur = currentFiles.get(relPath)
        if (!cur || cur.sha256 !== orig.sha256 || cur.mode !== orig.mode) {
          const targetFull = path.resolve(snapshot.workspaceDir, relPath)
          await fsp.mkdir(path.dirname(targetFull), { recursive: true })
          await fsp.writeFile(targetFull, orig.bytes, { mode: orig.mode })
          restored.push(relPath)
        }
      }

      restored.sort()
      return restored
    },
    catch: (err) =>
      new RollbackRegistryError({
        code: "restore_failed",
        message: `Failed to restore workspace checkpoint '${snapshot.checkpointId}': ${err instanceof Error ? err.message : String(err)}`
      })
  })

export interface RecordedBatchStep {
  readonly stepIndex: number
  readonly toolKey: string
  readonly args: unknown
  readonly forwardResult: unknown
  readonly readOnly: boolean
  readonly inlineCompensate?: ToolCompensateFn<any, any> | undefined
}

export interface RollbackTransaction {
  readonly recordForwardStep: (step: RecordedBatchStep) => void
  readonly captureCheckpointEffect: (
    label?: string
  ) => Effect.Effect<WorkspaceCheckpointSnapshot | undefined, RollbackRegistryError>
  readonly getRecordedStepsCount: () => number
  readonly unwindEffect: (
    triggeredByStep: number,
    triggerReason: string
  ) => Effect.Effect<RollbackReport>
}

export interface BeginRollbackTransactionOptions {
  readonly workspaceDir?: string | undefined
  readonly captureInitialCheckpoint?: boolean | undefined
  readonly sessionId?: string | undefined
}

export interface RollbackToolRegistry {
  readonly registerTool: <A = unknown, R = unknown>(
    def: RollbackToolRegistration<A, R>
  ) => string
  readonly getTool: (toolKey: string) => RollbackToolRegistration<any, any> | undefined
  readonly hasCompensator: (toolKey: string) => boolean
  readonly listToolKeys: () => ReadonlyArray<string>
  readonly beginTransactionEffect: (
    options?: BeginRollbackTransactionOptions
  ) => Effect.Effect<RollbackTransaction, RollbackRegistryError>
}

function normalizeToolKey(def: {
  readonly toolKey?: string | undefined
  readonly namespace?: string | undefined
  readonly name: string
}): string {
  if (def.toolKey && def.toolKey.trim().length > 0) {
    return def.toolKey.trim()
  }
  const ns = def.namespace?.trim() ?? ""
  return ns.length > 0 ? `${ns}.${def.name.trim()}` : def.name.trim()
}

function safeCloneSnapshot(value: unknown): unknown {
  if (value === undefined || value === null || typeof value !== "object") {
    return value
  }
  try {
    return structuredClone(value)
  } catch {
    const json = JSON.stringify(value)
    return json === undefined ? undefined : (JSON.parse(json) as unknown)
  }
}

export function createRollbackToolRegistry(
  initialTools?: ReadonlyArray<RollbackToolRegistration<any, any>>
): RollbackToolRegistry {
  const toolsByKey = new Map<string, RollbackToolRegistration<any, any>>()

  const registerTool = <A = unknown, R = unknown>(def: RollbackToolRegistration<A, R>): string => {
    const key = normalizeToolKey(def)
    toolsByKey.set(key, {
      ...def,
      toolKey: key
    })
    return key
  }

  for (const init of initialTools ?? []) {
    registerTool(init)
  }

  return {
    registerTool,
    getTool: (toolKey) => toolsByKey.get(toolKey.trim()),
    hasCompensator: (toolKey) => Boolean(toolsByKey.get(toolKey.trim())?.compensate),
    listToolKeys: () => Array.from(toolsByKey.keys()),

    beginTransactionEffect: (options) =>
      Effect.gen(function* () {
        const recordedSteps: Array<RecordedBatchStep> = []
        let activeCheckpoint: WorkspaceCheckpointSnapshot | undefined

        if (options?.workspaceDir && options.captureInitialCheckpoint !== false) {
          activeCheckpoint = yield* captureWorkspaceCheckpointEffect(
            options.workspaceDir,
            "batch-initial"
          )
        }

        const captureCheckpointEffect = (
          label = "code.checkpoint"
        ): Effect.Effect<WorkspaceCheckpointSnapshot | undefined, RollbackRegistryError> =>
          Effect.gen(function* () {
            if (!options?.workspaceDir) {
              return undefined
            }
            const snap = yield* captureWorkspaceCheckpointEffect(options.workspaceDir, label)
            activeCheckpoint = snap
            return snap
          })

        const recordForwardStep = (step: RecordedBatchStep): void => {
          recordedSteps.push({
            stepIndex: step.stepIndex,
            toolKey: step.toolKey,
            args: safeCloneSnapshot(step.args),
            forwardResult: safeCloneSnapshot(step.forwardResult),
            readOnly: step.readOnly,
            ...(step.inlineCompensate ? { inlineCompensate: step.inlineCompensate } : {})
          })
        }

        const unwindEffect = (
          triggeredByStep: number,
          triggerReason: string
        ): Effect.Effect<RollbackReport> =>
          Effect.gen(function* () {
            const compensatedCalls: Array<CompensatedCallRecord> = []
            const unrollableSteps: Array<UnrollableStepRecord> = []

            // Strict LIFO (reverse) unwind order: step k-1 down to 0!
            for (let idx = recordedSteps.length - 1; idx >= 0; idx -= 1) {
              const step = recordedSteps[idx]!
              if (step.readOnly) {
                continue
              }
              const registered = toolsByKey.get(step.toolKey)
              const compensateFn = step.inlineCompensate ?? registered?.compensate
              if (!compensateFn) {
                unrollableSteps.push({
                  stepIndex: step.stepIndex,
                  toolKey: step.toolKey,
                  reason: "no_compensate_handler"
                })
                continue
              }

              const compCtx: RollbackCompensationContext = {
                stepIndex: step.stepIndex,
                toolKey: step.toolKey,
                failureReason: triggerReason,
                ...(options?.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
                ...(options?.workspaceDir !== undefined ? { cwd: options.workspaceDir } : {})
              }

              const compExit = yield* Effect.exit(
                Effect.suspend(() => compensateFn(step.args, step.forwardResult, compCtx))
              )
              if (Exit.isSuccess(compExit)) {
                compensatedCalls.push({
                  stepIndex: step.stepIndex,
                  toolKey: step.toolKey,
                  status: "compensated"
                })
              } else {
                const squashed = Cause.squash(compExit.cause)
                const errMsg =
                  squashed instanceof Error
                    ? squashed.message
                    : typeof (squashed as { readonly message?: unknown })?.message === "string"
                      ? String((squashed as { readonly message: string }).message)
                      : Cause.pretty(compExit.cause)
                compensatedCalls.push({
                  stepIndex: step.stepIndex,
                  toolKey: step.toolKey,
                  status: "compensate_failed",
                  error: errMsg
                })
                unrollableSteps.push({
                  stepIndex: step.stepIndex,
                  toolKey: step.toolKey,
                  reason: "compensate_failed",
                  error: errMsg
                })
              }
            }

            let restoredFiles: ReadonlyArray<string> = []
            if (activeCheckpoint) {
              const restoreExit = yield* Effect.result(
                restoreWorkspaceCheckpointEffect(activeCheckpoint)
              )
              if (restoreExit._tag === "Success") {
                restoredFiles = restoreExit.success
              }
            }

            return {
              triggeredByStep,
              triggerReason,
              ...(activeCheckpoint ? { checkpointId: activeCheckpoint.checkpointId } : {}),
              restoredFiles,
              compensatedCalls,
              unrollableSteps
            }
          })

        return {
          recordForwardStep,
          captureCheckpointEffect,
          getRecordedStepsCount: () => recordedSteps.length,
          unwindEffect
        }
      })
  }
}

export class RollbackRegistryService extends Context.Service<
  RollbackRegistryService,
  RollbackToolRegistry
>()("@openagentsinc/agent/plugin/RollbackRegistryService") {}

/**
 * Helper for Psionic Gym (`psi plugin test`, `PLG-05`) verifying that a tool's `execute` +
 * `compensate` round-trip restores exact workspace `treeDigest` byte-identity.
 */
export const verifyToolRoundTripRollbackEffect = <A = unknown>(input: {
  readonly registry: RollbackToolRegistry
  readonly toolKey: string
  readonly args: A
  readonly workspaceDir: string
}): Effect.Effect<
  {
    readonly byteIdenticalAfterRollback: boolean
    readonly preTreeDigest: string
    readonly postRollbackTreeDigest: string
    readonly report: RollbackReport
  },
  RollbackRegistryError
> =>
  Effect.gen(function* () {
    const tool = input.registry.getTool(input.toolKey)
    if (!tool) {
      return yield* new RollbackRegistryError({
        code: "unknown_tool",
        toolKey: input.toolKey,
        message: `Tool '${input.toolKey}' is not registered in RollbackToolRegistry.`
      })
    }
    const beforeSnap = yield* captureWorkspaceCheckpointEffect(input.workspaceDir, "roundtrip-pre")
    const tx = yield* input.registry.beginTransactionEffect({
      workspaceDir: input.workspaceDir,
      captureInitialCheckpoint: false
    })
    const fwdResult = yield* tool.execute(input.args).pipe(
      Effect.mapError(
        (err) =>
          new RollbackRegistryError({
            code: "forward_execution_failed",
            toolKey: input.toolKey,
            message: err instanceof Error ? err.message : String(err)
          })
      )
    )
    tx.recordForwardStep({
      stepIndex: 0,
      toolKey: input.toolKey,
      args: input.args,
      forwardResult: fwdResult,
      readOnly: Boolean(tool.readOnly)
    })
    const report = yield* tx.unwindEffect(1, "roundtrip_verification")
    if (report.unrollableSteps.length > 0) {
      const reasons = report.unrollableSteps
        .map((u) => `${u.toolKey}(${u.reason}${u.error ? `:${u.error}` : ""})`)
        .join(", ")
      return yield* new RollbackRegistryError({
        code: "roundtrip_mismatch",
        toolKey: input.toolKey,
        message: `Rollback round-trip had unrollable step(s): ${reasons}.`
      })
    }
    const afterSnap = yield* captureWorkspaceCheckpointEffect(input.workspaceDir, "roundtrip-post")
    const byteIdenticalAfterRollback = beforeSnap.treeDigest === afterSnap.treeDigest
    if (!byteIdenticalAfterRollback) {
      return yield* new RollbackRegistryError({
        code: "roundtrip_mismatch",
        toolKey: input.toolKey,
        message: `Workspace tree digest after compensate (${afterSnap.treeDigest}) did not match pre-execution digest (${beforeSnap.treeDigest}).`
      })
    }
    return {
      byteIdenticalAfterRollback,
      preTreeDigest: beforeSnap.treeDigest,
      postRollbackTreeDigest: afterSnap.treeDigest,
      report
    }
  })

export function formatRollbackReportBlock(report: RollbackReport): string {
  const parts: Array<string> = []
  if (report.compensatedCalls.length > 0) {
    parts.push(
      `compensated=[${report.compensatedCalls
        .map((c) => `${c.toolKey}@step#${c.stepIndex}:${c.status}`)
        .join(", ")}]`
    )
  }
  if (report.restoredFiles.length > 0) {
    parts.push(`restoredFiles=[${report.restoredFiles.join(", ")}]`)
  }
  if (report.unrollableSteps.length > 0) {
    parts.push(
      `unrollable=[${report.unrollableSteps
        .map((u) => `${u.toolKey}@step#${u.stepIndex}:${u.reason}`)
        .join(", ")}]`
    )
  }
  return parts.length > 0
    ? `[RollbackReport step#${report.triggeredByStep}] ${parts.join(" ")}`
    : ""
}
