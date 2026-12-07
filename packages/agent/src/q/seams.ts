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
import path from "node:path"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"

const execFileAsync = promisify(execFile)

export interface QSubprocessResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly timedOut: boolean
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
 * Helper demonstrating safe optional seam lookup (`Option<QCompactionEngineApi>`),
 * preventing `dsh` PM-0001 foreign-shadow crashes.
 */
export const lookupOptionalCompactionEngine = Effect.serviceOption(QCompactionEngine)
