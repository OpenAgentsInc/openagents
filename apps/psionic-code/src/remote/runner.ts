/**
 * Layer 8 — Self-Hosted Runner (`SelfHostedRunner` & `psionic-code self-hosted-runner`).
 *
 * Polls/accepts dispatched work units from a remote coordinator URL, executes each work
 * unit inside either an isolated Git worktree (`mode: "worktree"`) or the target workspace
 * directory (`mode: "same-dir"`), streams incremental turn events back to the coordinator,
 * and uploads structured completion results.
 */
import crypto from "node:crypto"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { ServerConnection } from "@openagentsinc/agent/client/index.ts"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import {
  ChatTurnEvent,
  type ChatEndpoint,
  type ExecutionMode
} from "../chat/provider.ts"
import type { ChatSession, ChatSessionOptions } from "../chat/session.ts"
import {
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  type IsolatedWorktreeFinalizeResult,
  type IsolatedWorktreeHandle
} from "../chat/worktreeIsolation.ts"
import { makeChatSessionDriver } from "../server/sessionDriver.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

const runRunnerBoundary = Effect.runPromiseWith(Context.empty())

export type RunnerExecutionMode = "worktree" | "same-dir"

export interface RunnerWorkUnit {
  readonly jobId: string
  readonly prompt: string
  readonly cwd?: string | undefined
  readonly mode?: RunnerExecutionMode | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly executionMode?: ExecutionMode | undefined
  readonly endpoint?: ChatEndpoint | undefined
  readonly systemPrompt?: string | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
}

export interface RunnerJobEventPayload {
  readonly seq: number
  readonly jobId: string
  readonly runnerId: string
  readonly timestamp: string
  readonly type: "job_started" | "turn_event" | "job_completed" | "job_failed"
  readonly event?: ChatTurnEvent | undefined
  readonly message?: string | undefined
}

export interface RunnerJobResult {
  readonly jobId: string
  readonly runnerId: string
  readonly ok: boolean
  readonly mode: RunnerExecutionMode
  readonly executedCwd: string
  readonly outputText: string
  readonly eventsSent: number
  readonly durationMs: number
  readonly worktree?: IsolatedWorktreeFinalizeResult | undefined
  readonly error?: string | undefined
}

export interface RunnerSessionFactoryContext {
  readonly job: RunnerWorkUnit
  readonly cwd: string
  readonly mode: RunnerExecutionMode
}

export type RunnerSessionFactory = (
  ctx: RunnerSessionFactoryContext
) => Promise<ChatSession> | ChatSession

export interface SelfHostedRunnerOptions {
  /** Base URL of the remote coordinator server (e.g. `https://coord.example.com` or `http://127.0.0.1:9999`). */
  readonly coordinatorUrl: string
  /** Optional bearer token sent on coordinator poll/event/complete requests. */
  readonly authToken?: string | undefined
  /** Unique identifier for this runner instance (auto-generated if omitted). */
  readonly runnerId?: string | undefined
  /** Default worker isolation mode: `"worktree"` or `"same-dir"` (default: `"same-dir"`). */
  readonly mode?: RunnerExecutionMode | undefined
  /** Default workspace directory when a dispatched job omits `cwd`. */
  readonly cwd?: string | undefined
  /** Optional runner capability labels sent during polling. */
  readonly labels?: ReadonlyArray<string> | undefined
  /** Poll interval in ms when idle (default: `1000`). */
  readonly pollIntervalMs?: number | undefined
  /** Injectable `fetch` implementation for coordinator HTTP requests (defaults to global `fetch`). */
  readonly fetchImpl?: typeof fetch | undefined
  /** Optional `fetch` implementation passed into `session.streamTurn(...)` (useful for tests). */
  readonly modelFetchImpl?: typeof fetch | undefined
  /** Optional custom `ChatSession` factory (useful for tests or custom tool sets). */
  readonly sessionFactory?: RunnerSessionFactory | undefined
  /** Optional default `ChatEndpoint`. */
  readonly defaultEndpoint?: ChatEndpoint | undefined
  /** Optional default `ChatSessionOptions`. */
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  /** Optional default workspace tools. */
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
}

export class SelfHostedRunner {
  readonly runnerId: string
  readonly coordinatorUrl: string
  readonly defaultMode: RunnerExecutionMode
  readonly defaultCwd: string
  readonly labels: ReadonlyArray<string>

  private readonly authToken?: string | undefined
  private readonly pollIntervalMs: number
  private readonly fetchImpl: typeof fetch
  private readonly modelFetchImpl?: typeof fetch | undefined
  private readonly sessionFactory?: RunnerSessionFactory | undefined
  private readonly defaultEndpoint?: ChatEndpoint | undefined
  private readonly defaultSessionOptions?: ChatSessionOptions | undefined
  private readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined

  private running = false
  private stopRequested = false
  private activeAbortController: AbortController | undefined
  private completedJobsCount = 0

  constructor(options: SelfHostedRunnerOptions) {
    this.coordinatorUrl = options.coordinatorUrl.replace(/\/+$/, "")
    this.authToken = options.authToken
    this.runnerId = options.runnerId?.trim() || `runner_${crypto.randomBytes(6).toString("hex")}`
    this.defaultMode = options.mode ?? "same-dir"
    this.defaultCwd = path.resolve(options.cwd ?? process.cwd())
    this.labels = options.labels ? [...options.labels] : []
    this.pollIntervalMs = Math.max(25, options.pollIntervalMs ?? 1_000)
    this.fetchImpl = options.fetchImpl ?? fetch
    this.modelFetchImpl = options.modelFetchImpl
    this.sessionFactory = options.sessionFactory
    this.defaultEndpoint = options.defaultEndpoint
    this.defaultSessionOptions = options.defaultSessionOptions
    this.defaultTools = options.defaultTools
  }

  isRunning(): boolean {
    return this.running
  }

  getCompletedJobsCount(): number {
    return this.completedJobsCount
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-psionic-runner-id": this.runnerId
    }
    if (this.authToken) {
      headers["authorization"] = `Bearer ${this.authToken}`
    }
    return headers
  }

  /**
   * Poll the coordinator once for a dispatched work unit.
   * Returns the executed `RunnerJobResult` if a job was dispatched, or `undefined` if idle.
   */
  async pollOnce(): Promise<RunnerJobResult | undefined> {
    const response = await this.fetchImpl(`${this.coordinatorUrl}/v1/runners/poll`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({
        runnerId: this.runnerId,
        mode: this.defaultMode,
        cwd: this.defaultCwd,
        labels: this.labels
      })
    })

    if (response.status === 204) {
      return undefined
    }
    if (!response.ok) {
      throw new Error(`Coordinator poll failed with HTTP ${response.status}`)
    }

    const body = (await response.json()) as { readonly job?: RunnerWorkUnit | null }
    if (!body?.job || typeof body.job.jobId !== "string" || typeof body.job.prompt !== "string") {
      return undefined
    }

    return this.executeWorkUnit(body.job)
  }

  /**
   * Execute a single dispatched work unit in `worktree` or `same-dir` mode,
   * streaming events and uploading completion status back to the coordinator.
   */
  async executeWorkUnit(job: RunnerWorkUnit): Promise<RunnerJobResult> {
    const startedAt = Date.now()
    const effectiveMode: RunnerExecutionMode = job.mode ?? this.defaultMode
    const baseCwd = path.resolve(job.cwd ?? this.defaultCwd)

    let worktreeHandle: IsolatedWorktreeHandle | undefined
    let worktreeResult: IsolatedWorktreeFinalizeResult | undefined
    let executedCwd = baseCwd
    let seq = 0
    let eventsSent = 0
    let outputText = ""

    const sendEvent = async (
      type: RunnerJobEventPayload["type"],
      extra: { readonly event?: ChatTurnEvent | undefined; readonly message?: string | undefined } = {}
    ): Promise<void> => {
      seq += 1
      const payload: RunnerJobEventPayload = {
        seq,
        jobId: job.jobId,
        runnerId: this.runnerId,
        timestamp: new Date().toISOString(),
        type,
        ...(extra.event !== undefined ? { event: extra.event } : {}),
        ...(extra.message !== undefined ? { message: extra.message } : {})
      }
      try {
        await this.fetchImpl(
          `${this.coordinatorUrl}/v1/jobs/${encodeURIComponent(job.jobId)}/events`,
          {
            method: "POST",
            headers: this.buildHeaders(),
            body: JSON.stringify(payload)
          }
        )
        eventsSent += 1
      } catch {
        // Best-effort streaming event delivery; completion upload remains authoritative
      }
    }

    const controller = new AbortController()
    this.activeAbortController = controller

    try {
      if (effectiveMode === "worktree") {
        const created = createIsolatedWorktree({
          parentCwd: baseCwd,
          subagentId: `runner-${job.jobId}`
        })
        if (!created.ok) {
          throw new Error(created.error)
        }
        worktreeHandle = created.worktree
        executedCwd = created.worktree.childCwd
      }

      await sendEvent("job_started", {
        message: `Running job ${job.jobId} in ${effectiveMode} mode at ${executedCwd}`
      })

      const streamedEvents = await this.runJobViaClient(job, executedCwd, effectiveMode, controller.signal)
      for (const ev of streamedEvents) {
        if (ChatTurnEvent.guards.Delta(ev)) {
          outputText += ev.text
        } else if (ChatTurnEvent.guards.Done(ev) && ev.text.length > 0 && outputText.length === 0) {
          outputText = ev.text
        }
        await sendEvent("turn_event", { event: ev })
      }

      if (worktreeHandle) {
        worktreeResult = finalizeIsolatedWorktree(worktreeHandle)
        worktreeHandle = undefined
      }

      await sendEvent("job_completed", { message: "Completed successfully" })

      const result: RunnerJobResult = {
        jobId: job.jobId,
        runnerId: this.runnerId,
        ok: true,
        mode: effectiveMode,
        executedCwd,
        outputText,
        eventsSent,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(worktreeResult !== undefined ? { worktree: worktreeResult } : {})
      }

      await this.uploadCompletion(result)
      this.completedJobsCount += 1
      return result
    } catch (err) {
      if (worktreeHandle) {
        try {
          worktreeResult = finalizeIsolatedWorktree(worktreeHandle)
        } catch {
          // ignore cleanup failure
        }
      }
      const message = err instanceof Error ? err.message : String(err)
      await sendEvent("job_failed", { message })

      const result: RunnerJobResult = {
        jobId: job.jobId,
        runnerId: this.runnerId,
        ok: false,
        mode: effectiveMode,
        executedCwd,
        outputText,
        eventsSent,
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(worktreeResult !== undefined ? { worktree: worktreeResult } : {}),
        error: message
      }

      await this.uploadCompletion(result)
      this.completedJobsCount += 1
      return result
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = undefined
      }
    }
  }

  /**
   * Run the continuous polling loop until `stop()` is called or `maxJobs` completes.
   */
  async start(options: { readonly maxJobs?: number | undefined } = {}): Promise<void> {
    if (this.running) return
    this.running = true
    this.stopRequested = false
    let processed = 0

    try {
      while (!this.stopRequested) {
        try {
          const result = await this.pollOnce()
          if (result) {
            processed += 1
            if (options.maxJobs !== undefined && processed >= options.maxJobs) {
              break
            }
            continue
          }
        } catch {
          // Retry on next poll interval unless stopped
        }

        if (this.stopRequested) break
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.pollIntervalMs)
          timer.unref()
        })
      }
    } finally {
      this.running = false
    }
  }

  stop(): void {
    this.stopRequested = true
    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort(new Error("Self-hosted runner stopped"))
    }
  }

  private async runJobViaClient(
    job: RunnerWorkUnit,
    cwd: string,
    mode: RunnerExecutionMode,
    signal: AbortSignal
  ): Promise<ReadonlyArray<ChatTurnEvent>> {
    const mergedOptions: ChatSessionOptions = {
      ...this.defaultSessionOptions,
      ...(job.permissionMode !== undefined ? { permissionMode: job.permissionMode } : {}),
      ...(mode === "worktree" ? { worktreeRoot: cwd } : {})
    }
    const driver = makeChatSessionDriver({
      mode: job.executionMode ?? "auto",
      model: job.model,
      baseUrl: job.baseUrl,
      systemPrompt: job.systemPrompt,
      permissionMode: job.permissionMode,
      fetchImpl: this.modelFetchImpl,
      defaultEndpoint: job.endpoint ?? this.defaultEndpoint,
      defaultSessionOptions: mergedOptions,
      defaultTools: this.defaultTools,
      sessionFactory: this.sessionFactory
        ? ({ cwd: sessionCwd }) => this.sessionFactory!({ job, cwd: sessionCwd, mode })
        : undefined
    })

    return runRunnerBoundary(
      Effect.scoped(
        Effect.gen(function* () {
          const resolved = yield* ServerConnection.resolve({
            autostart: false,
            standalone: true,
            directory: cwd,
            version: PSIONIC_CODE_VERSION,
            serverOptions: { driver }
          })
          const client = resolved.client
          const created = yield* client.createSession({
            sessionID: `runner_${job.jobId}`,
            cwd,
            model: job.model ?? job.endpoint?.model,
            baseUrl: job.baseUrl ?? job.endpoint?.baseUrl,
            systemPrompt: job.systemPrompt,
            permissionMode: job.permissionMode
          })
          const logAbort = new AbortController()
          const onExtAbort = (): void => {
            logAbort.abort()
            void runRunnerBoundary(
              client.abort(created.id, { reason: "user", stopSession: false }).pipe(Effect.ignore)
            )
          }
          signal.addEventListener("abort", onExtAbort, { once: true })

          const events: Array<ChatTurnEvent> = []
          let turnError: string | undefined
          yield* client.prompt(created.id, { prompt: job.prompt })
          yield* client
            .followSessionLog(created.id, {
              afterSeq: created.latestSeq,
              follow: true,
              signal: logAbort.signal
            })
            .pipe(
              Stream.runForEach((entry) =>
                Effect.sync(() => {
                  if (entry.type === "turn_event" && entry.event !== undefined) {
                    events.push(entry.event as ChatTurnEvent)
                  } else if (entry.type === "turn_error") {
                    turnError = entry.error ?? "Runner job turn failed"
                    logAbort.abort()
                  } else if (entry.type === "turn_aborted" || entry.type === "turn_complete") {
                    logAbort.abort()
                  }
                })
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  signal.removeEventListener("abort", onExtAbort)
                }).pipe(Effect.andThen(client.removeSession(created.id).pipe(Effect.ignore)))
              )
            )
          if (turnError) {
            return yield* Effect.die(new Error(turnError))
          }
          return events
        })
      )
    )
  }

  private async uploadCompletion(result: RunnerJobResult): Promise<void> {
    const response = await this.fetchImpl(
      `${this.coordinatorUrl}/v1/jobs/${encodeURIComponent(result.jobId)}/complete`,
      {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify(result)
      }
    )
    if (!response.ok) {
      throw new Error(`Failed to upload job completion for '${result.jobId}': HTTP ${response.status}`)
    }
  }
}

export async function runSelfHostedRunnerCli(options: {
  readonly coordinatorUrl?: string | undefined
  readonly authToken?: string | undefined
  readonly mode?: RunnerExecutionMode | undefined
  readonly cwd?: string | undefined
  readonly pollIntervalMs?: number | undefined
  readonly once?: boolean | undefined
  readonly json?: boolean | undefined
}): Promise<number> {
  const url = options.coordinatorUrl?.trim() || process.env["PSIONIC_RUNNER_URL"]?.trim()
  if (!url) {
    process.stderr.write(
      "Usage: psionic-code self-hosted-runner --url <COORDINATOR_URL> [--token TOKEN] [--mode worktree|same-dir] [--cwd DIR] [--poll-ms N] [--once]\n"
    )
    return 2
  }

  const runner = new SelfHostedRunner({
    coordinatorUrl: url,
    authToken: options.authToken ?? process.env["PSIONIC_RUNNER_TOKEN"],
    mode: options.mode ?? "same-dir",
    cwd: options.cwd,
    pollIntervalMs: options.pollIntervalMs
  })

  if (options.once) {
    const result = await runner.pollOnce()
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ runnerId: runner.runnerId, result: result ?? null })}\n`)
    } else if (result) {
      process.stdout.write(
        `Job ${result.jobId} ${result.ok ? "completed" : "failed"} in ${result.durationMs}ms (${result.mode}).\n`
      )
    } else {
      process.stdout.write("No jobs available.\n")
    }
    return result && !result.ok ? 1 : 0
  }

  const onSig = (): void => {
    runner.stop()
  }
  process.once("SIGINT", onSig)
  process.once("SIGTERM", onSig)

  if (!options.json) {
    process.stdout.write(
      `Psionic Code self-hosted runner ${runner.runnerId} polling ${runner.coordinatorUrl} (mode=${runner.defaultMode}, cwd=${runner.defaultCwd}).\n`
    )
  }

  try {
    await runner.start()
    return 0
  } finally {
    process.off("SIGINT", onSig)
    process.off("SIGTERM", onSig)
  }
}
