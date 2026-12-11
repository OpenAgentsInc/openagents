// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 Effect Context.Service capability seams)
/**
 * Agent Q Three-Role Capability Seams & Atomic `QExecutionWorld`
 * (`packages/agent/src/q/seams.ts`, `MASTER_SPEC.md` §4.3).
 *
 * Uses Effect v4 `Context.Service` + `Layer` so missing dependencies fail at compile time
 * (`tsc`), opportunistic sibling reads return explicit `Option<Api>` (`Effect.serviceOption`),
 * and swapping a single `QExecutionWorld` moves `{ fs, subprocess, worktrees }` atomically.
 */
import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"
import type {
  QExecutionTarget,
  QInferenceTarget,
  QSecretEgressPolicy,
  QSplitFailoverPolicy,
  QSplitSessionBinding
} from "@openagentsinc/shared/agent-q-routing.ts"

const execFileAsync = promisify(execFile)

export interface QSubprocessResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly timedOut: boolean
}

export interface QStepZeroProbeSnapshot {
  readonly os: string
  readonly arch: string
  readonly shell: string
  readonly cwd: string
  readonly gitBranch: string
  readonly gitHead: string
  readonly gitDirtyCount: number
  readonly topLevelEntries: ReadonlyArray<string>
  readonly toolchains: ReadonlyArray<string>
}

export interface QExecutionWorldApi {
  readonly worldId: string
  readonly isolationKind:
    | "local-host"
    | "remote-host"
    | "macos-microvm"
    | "linux-seccomp"
    | "oa-vmm"
    | "cloud-boat"
  readonly rootCwd: string
  readonly probeStepZero?: (() => Promise<QStepZeroProbeSnapshot>) | undefined
  readonly fs: {
    readonly readText: (relOrAbsPath: string) => Promise<string>
    readonly writeText: (relOrAbsPath: string, content: string) => Promise<void>
    readonly exists: (relOrAbsPath: string) => Promise<boolean>
    readonly listDir: (relOrAbsPath: string) => Promise<ReadonlyArray<string>>
  }
  readonly subprocess: {
    readonly exec: (
      command: string,
      args: ReadonlyArray<string>,
      opts?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
    ) => Promise<QSubprocessResult>
  }
  readonly worktrees: {
    readonly createIsolated: (branchOrRef: string, targetDir: string) => Promise<string>
    readonly removeIsolated: (targetDir: string) => Promise<void>
  }
}

export class QExecutionWorld extends Context.Service<QExecutionWorld, QExecutionWorldApi>()(
  "@openagentsinc/agent/q/QExecutionWorld"
) {}

export interface QLlmRouteStreamRequest {
  readonly sessionId: string
  readonly messages: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly tools?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined
  readonly maxThinkingTokens?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface QLlmRouteApi {
  readonly routeId: string
  readonly isLocalZeroCost: boolean
  readonly prewarmPrefix: (systemMessages: ReadonlyArray<unknown>) => Promise<boolean>
  readonly complete: (req: QLlmRouteStreamRequest) => Promise<{
    readonly content: string
    readonly reasoningContent?: string | undefined
    readonly promptTokens: number
    readonly completionTokens: number
    readonly cachedTokens: number
  }>
}

export class QLlmRoute extends Context.Service<QLlmRoute, QLlmRouteApi>()(
  "@openagentsinc/agent/q/QLlmRoute"
) {}

export interface QCompactionOutcome {
  readonly compacted: boolean
  readonly usedZeroLlmPruner: boolean
  readonly tokensBefore: number
  readonly tokensAfter: number
  readonly summarySeq?: number | undefined
}

export interface QCompactionEngineApi {
  readonly compactIfNeeded: (sessionId: string, pressureRatio: number) => Promise<QCompactionOutcome>
  readonly compactNow: (sessionId: string) => Promise<QCompactionOutcome>
}

export class QCompactionEngine extends Context.Service<QCompactionEngine, QCompactionEngineApi>()(
  "@openagentsinc/agent/q/QCompactionEngine"
) {}

export interface QSubagentActivationSpec {
  readonly mode: "spawn" | "fork" | "external"
  readonly agentRole: string
  readonly prompt: string
  readonly cwd: string
  readonly seedMessages?: ReadonlyArray<unknown> | undefined
}

export interface QSubagentManagerApi {
  readonly startActivation: (spec: QSubagentActivationSpec) => Promise<{ readonly subagentId: string }>
  readonly sendMessage: (subagentId: string, message: string) => Promise<boolean>
}

export class QSubagentManager extends Context.Service<QSubagentManager, QSubagentManagerApi>()(
  "@openagentsinc/agent/q/QSubagentManager"
) {}

export interface QPtcRuntimeApi {
  readonly runtimeId: string
  readonly run: (input: {
    readonly program: string
    readonly bindings: Readonly<Record<string, (...args: ReadonlyArray<unknown>) => Promise<unknown>>>
    readonly cwd: string
    readonly timeoutMs: number
    readonly signal?: AbortSignal | undefined
  }) => Promise<{ readonly ok: boolean; readonly value?: unknown; readonly error?: string }>
}

export class QPtcRuntime extends Context.Service<QPtcRuntime, QPtcRuntimeApi>()(
  "@openagentsinc/agent/q/QPtcRuntime"
) {}

export interface QClassEExecReceipt {
  readonly ok: boolean
  readonly moduleId: string
  readonly code: string
  readonly outputs: ReadonlyArray<number>
  readonly sha256Receipt: string
  readonly weightEvalMicros: number
  readonly nativeCpuMicros: number
}

export interface QClassEExecutorApi {
  readonly listModules: () => ReadonlyArray<string>
  readonly invoke: (moduleId: string, inputs: ReadonlyArray<number>) => Promise<QClassEExecReceipt>
}

export class QClassEExecutor extends Context.Service<QClassEExecutor, QClassEExecutorApi>()(
  "@openagentsinc/agent/q/QClassEExecutor"
) {}

/**
 * Resolves `target` strictly inside `rootCwd` (refusing `..` traversal escapes).
 */
export const resolveConfinedWorkspacePath = (rootCwd: string, relOrAbsPath: string): string => {
  const absRoot = path.resolve(rootCwd)
  const candidate = path.isAbsolute(relOrAbsPath)
    ? path.resolve(relOrAbsPath)
    : path.resolve(absRoot, relOrAbsPath)
  const rel = path.relative(absRoot, candidate)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `[QExecutionWorld Confinement] Path "${relOrAbsPath}" escapes workspace root "${absRoot}"`
    )
  }
  return candidate
}

export const makeLocalHostExecutionWorld = (rootCwd: string): QExecutionWorldApi => {
  const absRoot = path.resolve(rootCwd)
  return {
    worldId: "world.local-host",
    isolationKind: "local-host",
    rootCwd: absRoot,
    fs: {
      readText: async (p) => fs.readFile(resolveConfinedWorkspacePath(absRoot, p), "utf8"),
      writeText: async (p, content) => {
        const target = resolveConfinedWorkspacePath(absRoot, p)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, content, "utf8")
      },
      exists: async (p) => {
        try {
          await fs.access(resolveConfinedWorkspacePath(absRoot, p))
          return true
        } catch {
          return false
        }
      },
      listDir: async (p) => fs.readdir(resolveConfinedWorkspacePath(absRoot, p))
    },
    subprocess: {
      exec: async (command, args, opts) => {
        const cwd = opts?.cwd ? resolveConfinedWorkspacePath(absRoot, opts.cwd) : absRoot
        const timeoutMs = Math.max(100, Math.min(opts?.timeoutMs ?? 30_000, 900_000))
        const t0 = performance.now()
        try {
          const { stdout, stderr } = await execFileAsync(command, [...args], {
            cwd,
            timeout: timeoutMs,
            maxBuffer: 8 * 1024 * 1024
          })
          return {
            exitCode: 0,
            stdout: String(stdout),
            stderr: String(stderr),
            durationMs: Math.round(performance.now() - t0),
            timedOut: false
          }
        } catch (err) {
          const e = err as {
            readonly code?: number | string
            readonly killed?: boolean
            readonly stdout?: string
            readonly stderr?: string
            readonly message?: string
          }
          const timedOut = Boolean(e.killed)
          return {
            exitCode: typeof e.code === "number" ? e.code : 1,
            stdout: typeof e.stdout === "string" ? e.stdout : "",
            stderr: typeof e.stderr === "string" ? e.stderr : (e.message ?? "subprocess_failed"),
            durationMs: Math.round(performance.now() - t0),
            timedOut
          }
        }
      }
    },
    worktrees: {
      createIsolated: async (branchOrRef, targetDir) => {
        const absTarget = path.resolve(targetDir)
        await execFileAsync(
          "git",
          [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "filter.lfs.process=",
            "worktree",
            "add",
            "--detach",
            absTarget,
            branchOrRef
          ],
          { cwd: absRoot, timeout: 30_000 }
        )
        return absTarget
      },
      removeIsolated: async (targetDir) => {
        const absTarget = path.resolve(targetDir)
        await execFileAsync("git", ["worktree", "remove", "--force", absTarget], {
          cwd: absRoot,
          timeout: 30_000
        })
      }
    }
  }
}

export const LocalHostExecutionWorldLayer = (rootCwd: string): Layer.Layer<QExecutionWorld> =>
  Layer.succeed(QExecutionWorld, makeLocalHostExecutionWorld(rootCwd))

/**
 * Runs a fast `StepZeroProbe` against any `QExecutionWorldApi` (`world.remote-host` single-RTT RPC
 * when `probeStepZero` is wired, or bounded local `git`/directory probe on `world.local-host`).
 */
export const runStepZeroProbeOnExecutionWorld = async (
  world: QExecutionWorldApi
): Promise<QStepZeroProbeSnapshot> => {
  if (typeof world.probeStepZero === "function") {
    return await world.probeStepZero()
  }
  const topRaw = await world.fs.listDir(".").catch(() => [] as ReadonlyArray<string>)
  const topLevelEntries = [...topRaw].sort().slice(0, 64)
  const branchRes = await world.subprocess
    .exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 3_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", durationMs: 0, timedOut: false }))
  const headRes = await world.subprocess
    .exec("git", ["rev-parse", "--short=12", "HEAD"], { timeoutMs: 3_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", durationMs: 0, timedOut: false }))
  const dirtyRes = await world.subprocess
    .exec("git", ["status", "--porcelain"], { timeoutMs: 3_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", durationMs: 0, timedOut: false }))
  const gitDirtyCount =
    dirtyRes.exitCode === 0
      ? dirtyRes.stdout
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length > 0).length
      : 0
  return {
    os: process.platform,
    arch: process.arch,
    shell: process.env["SHELL"] || "/bin/sh",
    cwd: world.rootCwd,
    gitBranch: branchRes.exitCode === 0 ? branchRes.stdout.trim() : "",
    gitHead: headRes.exitCode === 0 ? headRes.stdout.trim() : "",
    gitDirtyCount,
    topLevelEntries,
    toolchains: [os.release()]
  }
}

const xmlEscapeAttr = (val: string): string =>
  val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")

/**
 * Formats an append-only `<context_delta kind="execution_host_changed">` block so mid-session
 * execution-host switches (`local <-> remote`) preserve 100% byte-identical `Snapshot A + B`
 * prefixes on earlier turns while informing Qwen4 of the new execution workspace.
 */
export const formatExecutionHostChangedDelta = (input: {
  readonly previousTarget: QExecutionTarget
  readonly nextTarget: QExecutionTarget
  readonly probe: QStepZeroProbeSnapshot
}): string => {
  const fromHost =
    input.previousTarget.kind === "local" ? "local" : input.previousTarget.hostId
  const toHost = input.nextTarget.kind === "local" ? "local" : input.nextTarget.hostId
  const toLabel =
    input.nextTarget.kind === "local" ? "This Computer" : input.nextTarget.hostLabel
  const entries = input.probe.topLevelEntries.slice(0, 24).join(", ")
  return [
    `<context_delta kind="execution_host_changed" from_host="${xmlEscapeAttr(fromHost)}" to_host="${xmlEscapeAttr(toHost)}" host_label="${xmlEscapeAttr(toLabel)}" cwd="${xmlEscapeAttr(input.probe.cwd)}" os="${xmlEscapeAttr(input.probe.os)}" arch="${xmlEscapeAttr(input.probe.arch)}" git_branch="${xmlEscapeAttr(input.probe.gitBranch)}" git_head="${xmlEscapeAttr(input.probe.gitHead)}" git_dirty="${input.probe.gitDirtyCount}">`,
    `Execution target switched to ${toLabel} (${input.probe.os}/${input.probe.arch}) at ${input.probe.cwd}.`,
    ...(entries.length > 0 ? [`Top-level entries: ${entries}`] : []),
    `</context_delta>`
  ].join("\n")
}

export type QSplitCanonicalMode =
  | "local_unified"
  | "q_remote_brain"
  | "q_remote_hands"
  | "q_dual_remote"

export const classifyQSplitMode = (binding: {
  readonly inference: QInferenceTarget
  readonly execution: QExecutionTarget
}): QSplitCanonicalMode => {
  const infRemote = binding.inference.kind === "connected_host"
  const execRemote = binding.execution.kind === "connected_host"
  if (infRemote && !execRemote) return "q_remote_brain"
  if (!infRemote && execRemote) return "q_remote_hands"
  if (infRemote && execRemote) return "q_dual_remote"
  return "local_unified"
}

export interface QSplitSessionBindingFactories<TRoute = unknown> {
  readonly createExecutionWorld: (target: QExecutionTarget) => Promise<{
    readonly world: QExecutionWorldApi
    readonly close?: (() => void) | undefined
  }> | {
    readonly world: QExecutionWorldApi
    readonly close?: (() => void) | undefined
  }
  readonly resolveInferenceRoute?:
    | ((binding: QSplitSessionBinding) => Promise<TRoute | null | undefined>)
    | undefined
  readonly onWorkspaceContextClear?: ((conversationId: string) => void) | undefined
}

interface ManagedSplitSessionState {
  binding: QSplitSessionBinding
  world: QExecutionWorldApi
  closeWorld?: (() => void) | undefined
  lastProbe: QStepZeroProbeSnapshot | null
  pendingContextDeltas: Array<string>
}

/**
 * Orthogonal `QSplitSessionBinding` coordinator (`QLlmRoute ⊥ QExecutionWorld`, `OO-03`):
 *   - `Q-Remote-Brain`: `(QLlmRoute = remote_tailnet | remote_relay | cloud_e2ee_tunnel, QExecutionWorld = world.local-host)`
 *   - `Q-Remote-Hands`: `(QLlmRoute = local_loopback | remote_tailnet, QExecutionWorld = world.remote-host)`
 *   - Switching `execution` host runs `StepZeroProbe`, clears `/v1/workspace-context`, and queues
 *     `<context_delta kind="execution_host_changed">` without mutating `Snapshot A + B` history.
 *   - Switching `inference` host updates `QLlmRoute` while preserving transcript + `QExecutionWorld`.
 */
export class QSplitSessionBindingManager<TRoute = unknown> {
  private readonly sessions = new Map<string, ManagedSplitSessionState>()
  private readonly factories: QSplitSessionBindingFactories<TRoute>

  constructor(factories: QSplitSessionBindingFactories<TRoute>) {
    this.factories = factories
  }

  async bindSession(input: {
    readonly conversationId: string
    readonly inference: QInferenceTarget
    readonly execution: QExecutionTarget
    readonly failoverPolicy?: QSplitFailoverPolicy | undefined
    readonly secretEgressPolicy?: QSecretEgressPolicy | undefined
    readonly nowMs?: number | undefined
  }): Promise<{
    readonly binding: QSplitSessionBinding
    readonly mode: QSplitCanonicalMode
    readonly world: QExecutionWorldApi
    readonly probe: QStepZeroProbeSnapshot
  }> {
    const existing = this.sessions.get(input.conversationId)
    if (existing?.closeWorld) {
      existing.closeWorld()
    }
    const binding: QSplitSessionBinding = {
      version: 1,
      conversationId: input.conversationId,
      inference: input.inference,
      execution: input.execution,
      failoverPolicy: input.failoverPolicy ?? "ask",
      secretEgressPolicy:
        input.secretEgressPolicy ??
        (input.inference.kind === "connected_host" ? "scrub_secrets" : "raw_owner_only"),
      updatedAtMs: input.nowMs ?? Date.now()
    }
    const created = await this.factories.createExecutionWorld(binding.execution)
    const probe = await runStepZeroProbeOnExecutionWorld(created.world)
    this.sessions.set(input.conversationId, {
      binding,
      world: created.world,
      closeWorld: created.close,
      lastProbe: probe,
      pendingContextDeltas: []
    })
    return {
      binding,
      mode: classifyQSplitMode(binding),
      world: created.world,
      probe
    }
  }

  getBinding(conversationId: string): QSplitSessionBinding | undefined {
    return this.sessions.get(conversationId)?.binding
  }

  getExecutionWorld(conversationId: string): QExecutionWorldApi | undefined {
    return this.sessions.get(conversationId)?.world
  }

  getLastStepZeroProbe(conversationId: string): QStepZeroProbeSnapshot | null {
    return this.sessions.get(conversationId)?.lastProbe ?? null
  }

  async resolveRoute(conversationId: string | undefined): Promise<TRoute | null | undefined> {
    if (!conversationId || !this.factories.resolveInferenceRoute) return null
    const st = this.sessions.get(conversationId)
    if (!st) return null
    return await this.factories.resolveInferenceRoute(st.binding)
  }

  async switchInferenceTarget(
    conversationId: string,
    nextInference: QInferenceTarget,
    opts?: {
      readonly secretEgressPolicy?: QSecretEgressPolicy | undefined
      readonly failoverPolicy?: QSplitFailoverPolicy | undefined
      readonly nowMs?: number | undefined
    }
  ): Promise<QSplitSessionBinding> {
    const st = this.sessions.get(conversationId)
    if (!st) {
      throw new Error(`Unknown QSplit session binding: ${conversationId}`)
    }
    const updated: QSplitSessionBinding = {
      ...st.binding,
      inference: nextInference,
      failoverPolicy: opts?.failoverPolicy ?? st.binding.failoverPolicy,
      secretEgressPolicy:
        opts?.secretEgressPolicy ??
        (nextInference.kind === "connected_host" ? "scrub_secrets" : st.binding.secretEgressPolicy),
      updatedAtMs: opts?.nowMs ?? Date.now()
    }
    st.binding = updated
    // Clear remote workspace-context cache so the newly selected inference host receives a fresh snapshot
    this.factories.onWorkspaceContextClear?.(conversationId)
    return updated
  }

  async switchExecutionTarget(
    conversationId: string,
    nextExecution: QExecutionTarget,
    nowMs = Date.now()
  ): Promise<{
    readonly binding: QSplitSessionBinding
    readonly world: QExecutionWorldApi
    readonly probe: QStepZeroProbeSnapshot
    readonly contextDelta: string
  }> {
    const st = this.sessions.get(conversationId)
    if (!st) {
      throw new Error(`Unknown QSplit session binding: ${conversationId}`)
    }
    const previousTarget = st.binding.execution
    if (st.closeWorld) {
      st.closeWorld()
    }
    const created = await this.factories.createExecutionWorld(nextExecution)
    const probe = await runStepZeroProbeOnExecutionWorld(created.world)
    const contextDelta = formatExecutionHostChangedDelta({
      previousTarget,
      nextTarget: nextExecution,
      probe
    })
    const updated: QSplitSessionBinding = {
      ...st.binding,
      execution: nextExecution,
      updatedAtMs: nowMs
    }
    st.binding = updated
    st.world = created.world
    st.closeWorld = created.close
    st.lastProbe = probe
    st.pendingContextDeltas.push(contextDelta)
    this.factories.onWorkspaceContextClear?.(conversationId)
    return {
      binding: updated,
      world: created.world,
      probe,
      contextDelta
    }
  }

  consumePendingContextDelta(conversationId: string | undefined): string | null {
    if (!conversationId) return null
    const st = this.sessions.get(conversationId)
    if (!st || st.pendingContextDeltas.length === 0) return null
    const merged = st.pendingContextDeltas.join("\n")
    st.pendingContextDeltas.length = 0
    return merged
  }

  disposeSession(conversationId: string): void {
    const st = this.sessions.get(conversationId)
    if (!st) return
    st.closeWorld?.()
    this.sessions.delete(conversationId)
  }

  disposeAll(): void {
    for (const st of this.sessions.values()) {
      st.closeWorld?.()
    }
    this.sessions.clear()
  }
}

export interface QSplitBindingSeamApi {
  readonly getBinding: () => QSplitSessionBinding
  readonly getMode: () => QSplitCanonicalMode
}

export class QSplitBindingSeam extends Context.Service<QSplitBindingSeam, QSplitBindingSeamApi>()(
  "@openagentsinc/agent/q/QSplitBindingSeam"
) {}

/**
 * Composes an orthogonal `(QLlmRoute ⊥ QExecutionWorld ⊥ QSplitBindingSeam)` Effect v4 Layer
 * for any `QSplitSessionBinding` (`Q-Remote-Brain`, `Q-Remote-Hands`, or unified local).
 */
export const makeQSplitSessionLayer = (input: {
  readonly binding: QSplitSessionBinding
  readonly llmRoute: QLlmRouteApi
  readonly executionWorld: QExecutionWorldApi
}): Layer.Layer<QLlmRoute | QExecutionWorld | QSplitBindingSeam> =>
  Layer.mergeAll(
    Layer.succeed(QLlmRoute, input.llmRoute),
    Layer.succeed(QExecutionWorld, input.executionWorld),
    Layer.succeed(QSplitBindingSeam, {
      getBinding: () => input.binding,
      getMode: () => classifyQSplitMode(input.binding)
    })
  )

/**
 * Helper demonstrating safe optional seam lookup (`Option<QCompactionEngineApi>`),
 * preventing `dsh` PM-0001 foreign-shadow crashes.
 */
export const lookupOptionalCompactionEngine = Effect.serviceOption(QCompactionEngine)
