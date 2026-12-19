import type { PsionicRuntimeBackend } from "../psionic-engine/layers/desktopPluginTypes.ts"
import { Shell } from "./pluginContract.ts"
import { Effect, Exit, Scope } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  resolveOpenAgentsSessionsRoot,
  writeTerminalMirror
} from "../sessionArtifacts.ts"
import {
  extractEpochMs,
  extractJobTailPreviewLine,
  mapBackgroundJobKind,
  mapJobStatusToSubagentStatus,
  mapShellStatusToBackgroundJobStatus,
  MAX_JOB_OUTPUT_BYTES,
  readBoundedTailFromFile,
  stripAnsiEscapes,
  type TrackedBackgroundJobState,
  type TrackedShellMeta
} from "./engineHelpers.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import type {
  EngineBackgroundJobDetail,
  EngineBackgroundJobKind,
  EngineBackgroundJobSnapshot,
  EngineBackgroundJobStatus
} from "./engineTypes.ts"
import { resolveParentSessionId } from "./subagentQueries.ts"
import { belongsToActiveSession } from "./subagentTracker.ts"

export interface BackgroundJobPatch {
  readonly sessionId?: string | undefined
  readonly conversationId?: string | undefined
  readonly kind: EngineBackgroundJobKind
  readonly status: EngineBackgroundJobStatus
  readonly title?: string | undefined
  readonly command?: string | undefined
  readonly shellId?: string | undefined
  readonly cwd?: string | undefined
  readonly outputPath?: string | undefined
  readonly pid?: number | null | undefined
  readonly exitCode?: number | null | undefined
  readonly signal?: string | undefined
  readonly path?: string | undefined
  readonly model?: string | undefined
  readonly startedAtMs?: number | undefined
  readonly endedAtMs?: number | null | undefined
  readonly outputPreview?: string | undefined
  readonly output?: string | undefined
  readonly outputBytes?: number | undefined
  readonly outputTruncated?: boolean | undefined
  readonly tailPreview?: string | undefined
}

export function snapshotBackgroundJob(
  _ctx: OpenAgentsEngineContext,
  job: TrackedBackgroundJobState
): EngineBackgroundJobSnapshot {
  return {
    id: job.id,
    sessionId: job.sessionId,
    conversationId: job.conversationId,
    kind: job.kind,
    status: job.status,
    title: job.title,
    command: job.command,
    shellId: job.shellId,
    cwd: job.cwd,
    outputPath: job.outputPath,
    pid: job.pid,
    exitCode: job.exitCode,
    signal: job.signal,
    path: job.path,
    model: job.model,
    startedAtMs: job.startedAtMs,
    endedAtMs: job.endedAtMs,
    outputPreview: job.outputPreview
  }
}

export function detailBackgroundJob(
  ctx: OpenAgentsEngineContext,
  job: TrackedBackgroundJobState
): EngineBackgroundJobDetail {
  return {
    ...snapshotBackgroundJob(ctx, job),
    output: job.output,
    outputBytes: job.outputBytes,
    outputTruncated: job.outputTruncated
  }
}

export function findBackgroundJobByShellId(
  ctx: OpenAgentsEngineContext,
  shellId: string
): TrackedBackgroundJobState | null {
  const direct = ctx.backgroundJobs.get(shellId)
  if (direct && (direct.shellId === shellId || direct.id === shellId)) return direct
  for (const job of ctx.backgroundJobs.values()) {
    if (job.shellId === shellId) return job
  }
  return null
}

export function recordShellInfo(
  ctx: OpenAgentsEngineContext,
  info: Record<string, unknown>
): void {
  const id = typeof info["id"] === "string" ? info["id"].trim() : ""
  if (id.length === 0) return
  const timeRec =
    typeof info["time"] === "object" && info["time"] !== null
      ? (info["time"] as Record<string, unknown>)
      : null
  const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
  const endedAtMs = extractEpochMs(timeRec?.["completed"])
  const exitCode = typeof info["exit"] === "number" && Number.isFinite(info["exit"]) ? info["exit"] : null
  const pid = typeof info["pid"] === "number" && Number.isFinite(info["pid"]) ? info["pid"] : null
  const meta: TrackedShellMeta = {
    id,
    status: typeof info["status"] === "string" ? info["status"] : "running",
    command: typeof info["command"] === "string" ? info["command"].trim() : "",
    cwd: typeof info["cwd"] === "string" ? info["cwd"].trim() : "",
    file: typeof info["file"] === "string" ? info["file"].trim() : "",
    pid,
    exitCode,
    signal: typeof info["signal"] === "string" ? info["signal"].trim() : "",
    startedAtMs,
    endedAtMs
  }
  ctx.shellInfoById.set(id, meta)
  const matched = findBackgroundJobByShellId(ctx, id)
  if (matched) {
    if (meta.command.length > 0 && matched.command.length === 0) matched.command = meta.command
    if (meta.command.length > 0 && matched.title.length === 0) matched.title = meta.command
    if (meta.cwd.length > 0) matched.cwd = meta.cwd
    if (meta.file.length > 0) matched.outputPath = meta.file
    if (meta.pid !== null) matched.pid = meta.pid
    if (meta.exitCode !== null) matched.exitCode = meta.exitCode
    if (meta.signal.length > 0) matched.signal = meta.signal
    if (meta.endedAtMs !== null && matched.endedAtMs === null) matched.endedAtMs = meta.endedAtMs
    emitBackgroundJobUpdate(ctx, matched)
  }
}

export function upsertBackgroundJob(
  ctx: OpenAgentsEngineContext,
  id: string,
  patch: BackgroundJobPatch
): TrackedBackgroundJobState {
  const existing = ctx.backgroundJobs.get(id)
  const shellMeta =
    patch.shellId && patch.shellId.length > 0
      ? ctx.shellInfoById.get(patch.shellId)
      : ctx.shellInfoById.get(id)
  const sessionId = patch.sessionId || existing?.sessionId || ""
  const conversationId =
    patch.conversationId ||
    (sessionId.length > 0 ? ctx.sessionToConv.get(sessionId) ?? "" : "") ||
    existing?.conversationId ||
    ""
  const previewPatch = patch.outputPreview ?? patch.tailPreview
  if (existing) {
    if (sessionId.length > 0) existing.sessionId = sessionId
    if (conversationId.length > 0) existing.conversationId = conversationId
    existing.kind = patch.kind
    existing.status = patch.status
    if (patch.title && patch.title.length > 0) existing.title = patch.title
    if (patch.command && patch.command.length > 0) existing.command = patch.command
    if (patch.shellId && patch.shellId.length > 0) existing.shellId = patch.shellId
    if (patch.cwd && patch.cwd.length > 0) existing.cwd = patch.cwd
    else if (shellMeta?.cwd && existing.cwd.length === 0) existing.cwd = shellMeta.cwd
    if (patch.outputPath && patch.outputPath.length > 0) existing.outputPath = patch.outputPath
    else if (shellMeta?.file && existing.outputPath.length === 0) existing.outputPath = shellMeta.file
    if (patch.pid !== undefined) existing.pid = patch.pid
    else if (shellMeta?.pid !== undefined && shellMeta.pid !== null && existing.pid === null) {
      existing.pid = shellMeta.pid
    }
    if (patch.exitCode !== undefined) existing.exitCode = patch.exitCode
    else if (shellMeta?.exitCode !== undefined && shellMeta.exitCode !== null && existing.exitCode === null) {
      existing.exitCode = shellMeta.exitCode
    }
    if (patch.signal !== undefined && patch.signal.length > 0) existing.signal = patch.signal
    else if (shellMeta?.signal && existing.signal.length === 0) existing.signal = shellMeta.signal
    if (patch.path !== undefined && patch.path.length > 0) existing.path = patch.path
    if (patch.model !== undefined && patch.model.length > 0) existing.model = patch.model
    if (patch.startedAtMs !== undefined && patch.startedAtMs > 0) {
      existing.startedAtMs =
        existing.startedAtMs > 0
          ? Math.min(existing.startedAtMs, patch.startedAtMs)
          : patch.startedAtMs
    }
    if (patch.endedAtMs !== undefined) existing.endedAtMs = patch.endedAtMs
    if (previewPatch !== undefined) existing.outputPreview = previewPatch
    if (patch.output !== undefined) existing.output = patch.output
    if (patch.outputBytes !== undefined) existing.outputBytes = patch.outputBytes
    if (patch.outputTruncated !== undefined) existing.outputTruncated = patch.outputTruncated
    return existing
  }
  const command = patch.command || shellMeta?.command || ""
  const title =
    patch.title ||
    command ||
    patch.path ||
    (patch.kind === "shell"
      ? "Background shell"
      : patch.kind === "image"
        ? "Image generation"
        : patch.kind === "video"
          ? "Video generation"
          : "Code task")
  const created: TrackedBackgroundJobState = {
    id,
    sessionId,
    conversationId,
    kind: patch.kind,
    status: patch.status,
    title,
    command,
    shellId: patch.shellId || (patch.kind === "shell" && id.startsWith("sh_") ? id : ""),
    cwd: patch.cwd || shellMeta?.cwd || (sessionId ? ctx.sessionCwd.get(sessionId) ?? ctx.cwd : ctx.cwd),
    outputPath: patch.outputPath || shellMeta?.file || "",
    pid: patch.pid ?? shellMeta?.pid ?? null,
    exitCode: patch.exitCode ?? shellMeta?.exitCode ?? null,
    signal: patch.signal || shellMeta?.signal || "",
    path: patch.path || "",
    model: patch.model || "",
    startedAtMs: patch.startedAtMs ?? shellMeta?.startedAtMs ?? Date.now(),
    endedAtMs: patch.endedAtMs ?? shellMeta?.endedAtMs ?? null,
    outputPreview: previewPatch ?? "",
    output: patch.output ?? "",
    outputBytes: patch.outputBytes ?? 0,
    outputTruncated: patch.outputTruncated ?? false
  }
  ctx.backgroundJobs.set(id, created)
  return created
}

export function upsertBackgroundJobFromInfo(
  ctx: OpenAgentsEngineContext,
  info: Record<string, unknown>,
  kind: EngineBackgroundJobKind
): TrackedBackgroundJobState | null {
  const id = typeof info["id"] === "string" ? info["id"].trim() : ""
  const sessionId = typeof info["sessionID"] === "string" ? info["sessionID"].trim() : ""
  if (id.length === 0) return null
  const knownParent =
    ctx.backgroundJobs.has(id) ||
    (sessionId.length > 0 &&
      (ctx.managedSessions.has(sessionId) ||
        belongsToActiveSession(ctx, sessionId) ||
        ctx.subagents.has(sessionId)))
  const status = mapJobStatusToSubagentStatus(info["status"])
  if (!knownParent && status !== "running") return null

  const timeRec =
    typeof info["time"] === "object" && info["time"] !== null
      ? (info["time"] as Record<string, unknown>)
      : null
  const startedAtMs = extractEpochMs(timeRec?.["started"]) ?? Date.now()
  const endedAtMs = extractEpochMs(timeRec?.["completed"])
  const rawTitle = typeof info["title"] === "string" ? info["title"].trim() : ""
  const rawCommand = typeof info["command"] === "string" ? info["command"].trim() : ""
  const shellId =
    kind === "shell"
      ? (typeof info["shellID"] === "string" && info["shellID"].trim().length > 0
          ? info["shellID"].trim()
          : id.startsWith("sh_")
            ? id
            : "")
      : ""
  const assetPath = typeof info["path"] === "string" ? info["path"].trim() : ""
  const model = typeof info["model"] === "string" ? info["model"].trim() : ""
  const subParent = sessionId.length > 0 ? ctx.subagents.get(sessionId) : undefined
  const effectiveSessionId = subParent?.parentSessionId || sessionId
  const convId =
    (effectiveSessionId.length > 0 ? ctx.sessionToConv.get(effectiveSessionId) ?? "" : "") ||
    (belongsToActiveSession(ctx, effectiveSessionId) ? ctx.activeConversationId : "")

  return upsertBackgroundJob(ctx, id, {
    sessionId: effectiveSessionId,
    conversationId: convId,
    kind,
    status,
    title: rawTitle || rawCommand || assetPath || undefined,
    command: rawCommand || undefined,
    shellId: shellId || undefined,
    path: assetPath || undefined,
    model: model || undefined,
    startedAtMs,
    endedAtMs
  })
}

export function syncBackgroundShellTerminalMirror(
  ctx: OpenAgentsEngineContext,
  job: TrackedBackgroundJobState
): void {
  if (job.kind !== "shell") return
  const targetSessionId = job.sessionId || (ctx.activeSessionId ?? "")
  const targetShellId = job.shellId || job.id
  if (!targetSessionId || !targetShellId) return
  let scrollback = job.output
  if (!scrollback && job.outputPath.length > 0) {
    scrollback = readBoundedTailFromFile(job.outputPath, 32_000)?.output ?? ""
  }
  try {
    writeTerminalMirror({
      sessionId: targetSessionId,
      shellId: targetShellId,
      pid: job.pid,
      cwd: job.cwd || ctx.cwd,
      active: job.status === "running",
      lastCommand: job.command || job.title,
      lastExitCode: job.exitCode,
      startedAt: job.startedAtMs,
      scrollback,
      sessionsRoot: resolveOpenAgentsSessionsRoot(ctx.effectiveSessionsDir)
    })
  } catch (err) {
    recordNonFatalError("backgroundJobTracker", err, "write-terminal-mirror")
  }
}

export function emitBackgroundJobUpdate(
  ctx: OpenAgentsEngineContext,
  job: TrackedBackgroundJobState
): void {
  syncBackgroundShellTerminalMirror(ctx, job)
  const belongsToActive =
    (job.sessionId.length > 0 && belongsToActiveSession(ctx, job.sessionId)) ||
    (job.conversationId.length > 0 &&
      ctx.activeConversationId.length > 0 &&
      job.conversationId === ctx.activeConversationId) ||
    (job.sessionId.length === 0 && job.conversationId.length === 0)
  if (belongsToActive) {
    ctx.emit({ kind: "job_update", job: snapshotBackgroundJob(ctx, job) })
  }
}

export async function fetchShellMetaAndTail(
  ctx: OpenAgentsEngineContext,
  oc: PsionicRuntimeBackend,
  job: TrackedBackgroundJobState
): Promise<void> {
  if (job.kind !== "shell" || !job.shellId.startsWith("sh_")) return
  const sid = Shell.ID.make(job.shellId)
  const dir = (job.cwd || ctx.sessionCwd.get(job.sessionId) || ctx.cwd).trim()
  const loc = dir.length > 0 ? { directory: dir } : undefined

  const shellRes = await ctx.runPromise(
    oc.shell
      .get({ id: sid, ...(loc ? { location: loc } : {}) })
      .pipe(
        Effect.catch(() =>
          loc
            ? oc.shell.get({ id: sid }).pipe(Effect.catch(() => Effect.succeed(null)))
            : Effect.succeed(null)
        )
      )
  )
  if (shellRes && shellRes.data) {
    const s = shellRes.data
    if (s.command && job.command.length === 0) job.command = s.command
    if (s.command && job.title.length === 0) job.title = s.command
    if (s.cwd) job.cwd = s.cwd
    if (s.file) job.outputPath = s.file
    if (typeof s.pid === "number") job.pid = s.pid
    if (typeof s.exit === "number") job.exitCode = s.exit
    if (typeof s.signal === "string") job.signal = s.signal
    if (typeof s.time?.completed === "number" && job.endedAtMs === null) {
      job.endedAtMs = s.time.completed
    }
    if (s.status !== "running" && job.status === "running") {
      job.status = mapShellStatusToBackgroundJobStatus(s.status, job.exitCode)
    }
  }

  const firstOut = await ctx.runPromise(
    oc.shell
      .output({ id: sid, cursor: 0, limit: MAX_JOB_OUTPUT_BYTES, ...(loc ? { location: loc } : {}) })
      .pipe(
        Effect.catch(() =>
          loc
            ? oc.shell
                .output({ id: sid, cursor: 0, limit: MAX_JOB_OUTPUT_BYTES })
                .pipe(Effect.catch(() => Effect.succeed(null)))
            : Effect.succeed(null)
        )
      )
  )

  if (firstOut && firstOut.data) {
    let outData = firstOut.data
    if (outData.size > MAX_JOB_OUTPUT_BYTES) {
      const tailCursor = Math.max(0, outData.size - MAX_JOB_OUTPUT_BYTES)
      const tailOut = await ctx.runPromise(
        oc.shell
          .output({
            id: sid,
            cursor: tailCursor,
            limit: MAX_JOB_OUTPUT_BYTES,
            ...(loc ? { location: loc } : {})
          })
          .pipe(Effect.catch(() => Effect.succeed(null)))
      )
      if (tailOut && tailOut.data) {
        outData = tailOut.data
      }
    }
    const cleanOutput = stripAnsiEscapes(outData.output)
    job.output = cleanOutput
    job.outputBytes = outData.size
    job.outputTruncated = outData.size > MAX_JOB_OUTPUT_BYTES || outData.truncated
    const preview = extractJobTailPreviewLine(cleanOutput)
    if (preview.length > 0) job.outputPreview = preview
    syncBackgroundShellTerminalMirror(ctx, job)
    return
  }

  // Fallback to OpenCode's persisted shell output file on disk (survives app restarts).
  if (job.outputPath.length > 0) {
    const fromFile = readBoundedTailFromFile(job.outputPath, MAX_JOB_OUTPUT_BYTES)
    if (fromFile !== null) {
      job.output = fromFile.output
      job.outputBytes = fromFile.bytes
      job.outputTruncated = fromFile.truncated
      const preview = extractJobTailPreviewLine(fromFile.output)
      if (preview.length > 0) job.outputPreview = preview
    }
  }
  syncBackgroundShellTerminalMirror(ctx, job)
}

export async function refreshShellJobMetadataAndTail(
  ctx: OpenAgentsEngineContext,
  jobId: string
): Promise<void> {
  const job = ctx.backgroundJobs.get(jobId)
  const oc = ctx.opencode
  if (!job || !oc) return
  const prevPreview = job.outputPreview
  const prevPid = job.pid
  const prevExit = job.exitCode
  const prevStatus = job.status
  await fetchShellMetaAndTail(ctx, oc, job)
  if (
    job.outputPreview !== prevPreview ||
    job.pid !== prevPid ||
    job.exitCode !== prevExit ||
    job.status !== prevStatus
  ) {
    emitBackgroundJobUpdate(ctx, job)
  }
}

export async function hydrateJobsForConversation(
  ctx: OpenAgentsEngineContext,
  conversationId?: string
): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
  const targetConvId = conversationId?.trim() || ctx.activeConversationId
  const oc = await ctx.start().catch((err) => {
    recordNonFatalError("backgroundJobTracker", err, "list-jobs-start-engine")
    return null
  })
  if (!oc) {
    const cached = [...ctx.backgroundJobs.values()]
      .filter((j) =>
        targetConvId.length > 0
          ? j.conversationId === targetConvId ||
            (ctx.activeSessionId !== null && j.sessionId === ctx.activeSessionId)
          : ctx.activeSessionId !== null && j.sessionId === ctx.activeSessionId
      )
      .map((j) => snapshotBackgroundJob(ctx, j))
    ctx.emit({ kind: "jobs_sync", parentSessionId: ctx.activeSessionId ?? "", jobs: cached })
    return cached
  }
  const parentSid = await resolveParentSessionId(ctx, oc, conversationId)
  if (!parentSid) {
    ctx.emit({ kind: "jobs_sync", parentSessionId: "", jobs: [] })
    return []
  }
  const sessionDir = ctx.sessionCwd.get(parentSid) || ctx.cwd

  const [sessionJobs, listedShells] = await Promise.all([
    ctx.runPromise(
      oc.experimental.job
        .list({ sessionID: parentSid, descendants: true })
        .pipe(Effect.catch(() => Effect.succeed([])))
    ),
    ctx.runPromise(
      oc.shell
        .list(sessionDir ? { location: { directory: sessionDir } } : undefined)
        .pipe(Effect.catch(() => Effect.succeed(null)))
    )
  ])

  if (listedShells && Array.isArray(listedShells.data)) {
    for (const sh of listedShells.data) {
      recordShellInfo(ctx, sh as unknown as Record<string, unknown>)
    }
  }

  const includedIds = new Set<string>()
  const ingestList = (rawList: ReadonlyArray<unknown>): void => {
    for (const raw of rawList) {
      const info = raw as unknown as Record<string, unknown>
      const kind = mapBackgroundJobKind(info["kind"])
      if (kind === null) continue
      const tracked = upsertBackgroundJobFromInfo(ctx, info, kind)
      if (
        tracked &&
        (tracked.sessionId === parentSid ||
          (targetConvId.length > 0 && tracked.conversationId === targetConvId))
      ) {
        includedIds.add(tracked.id)
      }
    }
  }
  ingestList(Array.isArray(sessionJobs) ? sessionJobs : [])

  // Include any in-memory tracked jobs strictly belonging to this session/conversation.
  for (const job of ctx.backgroundJobs.values()) {
    if (
      job.sessionId === parentSid ||
      (targetConvId.length > 0 && job.conversationId === targetConvId)
    ) {
      includedIds.add(job.id)
    }
  }

  const jobs: Array<TrackedBackgroundJobState> = []
  for (const id of includedIds) {
    const job = ctx.backgroundJobs.get(id)
    if (!job) continue
    if (job.kind === "shell" && (job.status === "running" || job.outputPreview.length === 0)) {
      await fetchShellMetaAndTail(ctx, oc, job).catch((err) => {
        recordNonFatalError("backgroundJobTracker", err, "list-jobs-fetch-shell-tail")
      })
    }
    jobs.push(job)
  }

  jobs.sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1
    if (a.status !== "running" && b.status === "running") return 1
    return b.startedAtMs - a.startedAtMs
  })

  const snapshots = jobs.map((j) => snapshotBackgroundJob(ctx, j))
  ctx.emit({
    kind: "jobs_sync",
    parentSessionId: parentSid ?? "",
    jobs: snapshots
  })
  return snapshots
}

export async function listJobs(
  ctx: OpenAgentsEngineContext
): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
  return hydrateJobsForConversation(ctx, ctx.activeConversationId)
}

export async function getJobDetail(
  ctx: OpenAgentsEngineContext,
  jobId: string
): Promise<EngineBackgroundJobDetail | null> {
  const cleanId = jobId.trim()
  if (cleanId.length === 0) return null
  const oc = await ctx.start().catch((err) => {
    recordNonFatalError("backgroundJobTracker", err, "get-job-detail-start-engine")
    return null
  })
  let job = ctx.backgroundJobs.get(cleanId) ?? null
  if (!job && oc) {
    const allJobs = await ctx.runPromise(
      oc.experimental.job.list().pipe(Effect.catch(() => Effect.succeed([])))
    )
    for (const raw of Array.isArray(allJobs) ? allJobs : []) {
      const info = raw as unknown as Record<string, unknown>
      if (info["id"] !== cleanId) continue
      const kind = mapBackgroundJobKind(info["kind"])
      if (kind !== null) {
        job = upsertBackgroundJobFromInfo(ctx, info, kind)
      }
    }
  }
  if (!job) return null
  if (oc) {
    await fetchShellMetaAndTail(ctx, oc, job).catch((err) => {
      recordNonFatalError("backgroundJobTracker", err, "get-job-detail-fetch-shell-tail")
    })
  } else if (job.kind === "shell" && job.outputPath.length > 0) {
    const fromFile = readBoundedTailFromFile(job.outputPath, MAX_JOB_OUTPUT_BYTES)
    if (fromFile !== null) {
      job.output = fromFile.output
      job.outputBytes = fromFile.bytes
      job.outputTruncated = fromFile.truncated
      const preview = extractJobTailPreviewLine(fromFile.output)
      if (preview.length > 0) job.outputPreview = preview
    }
  }
  return detailBackgroundJob(ctx, job)
}

export async function stopJob(
  ctx: OpenAgentsEngineContext,
  jobId: string
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const cleanId = jobId.trim()
  if (cleanId.length === 0) {
    return { ok: false, error: "Background job ID is required." }
  }
  const oc = await ctx.start().catch((err) => {
    recordNonFatalError("backgroundJobTracker", err, "stop-job-start-engine")
    return null
  })
  if (!oc) return { ok: false, error: "Engine not started." }
  try {
    await ctx.runPromise(
      oc.experimental.job.cancel({ id: cleanId }).pipe(Effect.ignore)
    )
    const existing = ctx.backgroundJobs.get(cleanId)
    if (existing) {
      existing.status = "stopped"
      existing.endedAtMs = Date.now()
      await fetchShellMetaAndTail(ctx, oc, existing).catch((err) => {
        recordNonFatalError("backgroundJobTracker", err, "stop-job-fetch-shell-tail")
      })
      emitBackgroundJobUpdate(ctx, existing)
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function getClient(ctx: OpenAgentsEngineContext): PsionicRuntimeBackend | null {
  return ctx.opencode
}

export function getActiveLspServiceCount(ctx: OpenAgentsEngineContext): number {
  return ctx.lspWorkspaceManager.getActiveServiceCount()
}

export function getActiveLspProcessCount(ctx: OpenAgentsEngineContext): number {
  return ctx.lspWorkspaceManager.getActiveProcessCount()
}

export function closeEffect(ctx: OpenAgentsEngineContext): Effect.Effect<void> {
  return Effect.gen(function* () {
    ctx.closed = true
    ctx.finishActiveTurn()
    ctx.lspWorkspaceManager.dispose()
    if (ctx.ownsSidecarCoordinator) {
      ctx.sidecarCoordinator.close()
    }
    const adapters = [...ctx.externalSubagentAdapters]
    if (adapters.length > 0) {
      yield* Effect.promise(async () => {
        await Promise.race([
          Promise.allSettled(
            adapters.map((adapter) => Promise.resolve(adapter.close?.()))
          ),
          new Promise<void>((resolve) => setTimeout(resolve, 5000))
        ])
      }).pipe(Effect.ignore)
    }
    ctx.opencode = null
    ctx.bootPromise = null
    const scope = ctx.hostScope
    ctx.hostScope = null
    if (scope) {
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
    }
  })
}

export async function close(ctx: OpenAgentsEngineContext): Promise<void> {
  await ctx.runPromise(closeEffect(ctx))
  await ctx.runtime.dispose()
}
