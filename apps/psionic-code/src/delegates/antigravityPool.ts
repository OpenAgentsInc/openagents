/**
 * Layer 2 — Scope-Managed Warm Process Pool for `agy acp` / Generic ACP Stdio Subprocesses
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Reuses initialized `AcpClient` stdio processes keyed by `computeAcpLaunchFingerprint`
 * with idle TTL reaping and guaranteed `Scope.close` teardown so zero orphan subprocesses
 * survive normal exit, abort, or error.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  makeAcpClient,
  type AcpClient,
  type AcpClientRequestHandlers,
  type AcpError,
  type AcpInitializeResult
} from "@openagentsinc/effect-acp"
import { makeAcpStdioTransport } from "@openagentsinc/effect-acp/transports"
import { computeAcpLaunchFingerprint } from "@openagentsinc/shared/antigravity-acp-helpers.ts"

export const DEFAULT_ACP_POOL_IDLE_TTL_MS = 5 * 60 * 1000
export const DEFAULT_ACP_CONTROL_TIMEOUT_MS = 15_000

export interface AcpPoolLaunchSpec {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly authMode?: string | undefined
  readonly profileMode?: string | undefined
  readonly clientName?: string | undefined
  readonly clientVersion?: string | undefined
  readonly defaultTimeoutMs?: number | undefined
  readonly clientHandlers?: AcpClientRequestHandlers | undefined
}

interface PooledAcpEntry {
  readonly fingerprint: string
  readonly scope: Scope.Closeable
  readonly client: AcpClient
  readonly initResult: AcpInitializeResult
  inUse: boolean
  lastUsedAtMs: number
  closed: boolean
}

export interface AcquiredAcpLease {
  readonly client: AcpClient
  readonly initResult: AcpInitializeResult
  readonly fingerprint: string
  /** Return healthy client to the warm pool for reuse. */
  readonly release: () => Effect.Effect<void>
  /** Destroy client & terminate subprocess immediately (used on error/abort). */
  readonly invalidate: () => Effect.Effect<void>
}

export class AcpWarmProcessPool {
  private readonly entries: Array<PooledAcpEntry> = []
  private readonly idleTtlMs: number
  private readonly maxEntries: number

  constructor(options: { readonly idleTtlMs?: number; readonly maxEntries?: number } = {}) {
    this.idleTtlMs = Math.max(1_000, options.idleTtlMs ?? DEFAULT_ACP_POOL_IDLE_TTL_MS)
    this.maxEntries = Math.max(1, options.maxEntries ?? 4)
  }

  private closeEntry(entry: PooledAcpEntry): Effect.Effect<void> {
    if (entry.closed) return Effect.void
    entry.closed = true
    const idx = this.entries.indexOf(entry)
    if (idx >= 0) this.entries.splice(idx, 1)
    return Scope.close(entry.scope, Exit.void).pipe(Effect.catchDefect(() => Effect.void))
  }

  reapIdle(nowMs: number = Date.now()): Effect.Effect<number> {
    const expired = this.entries.filter(
      (e) => !e.inUse && !e.closed && nowMs - e.lastUsedAtMs >= this.idleTtlMs
    )
    return Effect.forEach(expired, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.as(expired.length))
  }

  acquire(spec: AcpPoolLaunchSpec): Effect.Effect<AcquiredAcpLease, AcpError> {
    const self = this
    return Effect.gen(function* () {
      yield* self.reapIdle()

      const fingerprint = computeAcpLaunchFingerprint({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: spec.env
      })

      // Reuse warm idle entry ONLY when no custom per-turn clientHandlers override is required,
      // OR always spawn fresh when caller supplies turn-specific clientHandlers (approvals/fs confinement).
      if (!spec.clientHandlers) {
        const reusable = self.entries.find(
          (e) => e.fingerprint === fingerprint && !e.inUse && !e.closed
        )
        if (reusable) {
          reusable.inUse = true
          reusable.lastUsedAtMs = Date.now()
          return {
            client: reusable.client,
            initResult: reusable.initResult,
            fingerprint,
            release: () =>
              Effect.sync(() => {
                reusable.inUse = false
                reusable.lastUsedAtMs = Date.now()
              }),
            invalidate: () => self.closeEntry(reusable)
          }
        }
      }

      // Evict oldest idle entry if at capacity
      if (self.entries.length >= self.maxEntries) {
        const oldestIdle = self.entries
          .filter((e) => !e.inUse && !e.closed)
          .sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs)[0]
        if (oldestIdle) {
          yield* self.closeEntry(oldestIdle)
        }
      }

      const scope = Scope.makeUnsafe()
      const setup = Effect.gen(function* () {
        const transport = yield* makeAcpStdioTransport({
          command: spec.command,
          args: spec.args,
          cwd: spec.cwd,
          env: spec.env,
          exactEnv: true,
          ignoreNonJsonLines: true
        })
        const client = yield* makeAcpClient(transport, {
          defaultTimeoutMs: spec.defaultTimeoutMs ?? DEFAULT_ACP_CONTROL_TIMEOUT_MS,
          clientHandlers: spec.clientHandlers
        })
        const initResult = yield* client.initialize({
          clientInfo: {
            name: spec.clientName ?? "psionic-code",
            version: spec.clientVersion ?? "0.3.0"
          },
          clientCapabilities: {
            fs: {
              readTextFile: true,
              writeTextFile: true
            }
          }
        })
        return { client, initResult }
      }).pipe(
        Scope.provide(scope),
        Effect.tapError(() =>
          Scope.close(scope, Exit.void).pipe(Effect.catchDefect(() => Effect.void))
        )
      )

      const { client, initResult } = yield* setup
      const entry: PooledAcpEntry = {
        fingerprint,
        scope,
        client,
        initResult,
        inUse: true,
        lastUsedAtMs: Date.now(),
        closed: false
      }
      self.entries.push(entry)

      return {
        client,
        initResult,
        fingerprint,
        release: () =>
          spec.clientHandlers
            ? self.closeEntry(entry)
            : Effect.sync(() => {
                entry.inUse = false
                entry.lastUsedAtMs = Date.now()
              }),
        invalidate: () => self.closeEntry(entry)
      }
    })
  }

  getActiveCount(): number {
    return this.entries.filter((e) => !e.closed).length
  }

  disposeAll(): Effect.Effect<void> {
    const snapshot = [...this.entries]
    return Effect.forEach(snapshot, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.asVoid)
  }
}
