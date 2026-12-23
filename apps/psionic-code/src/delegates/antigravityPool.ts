/**
 * Layer 2 — Scope-Managed Warm Process Pool for `agy acp` / Generic ACP Stdio Subprocesses
 * (Psionic Code v0.3+ ONLY — strictly behind `#capabilities/delegates`, 0 bytes in v0.2).
 *
 * Reuses initialized `AcpClient` stdio processes keyed by `computeAcpLaunchFingerprint`
 * with idle TTL reaping and guaranteed `Scope.close` teardown so zero orphan subprocesses
 * survive normal exit, abort, or error.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import {
  AcpProtocolError,
  makeAcpClient,
  type AcpClient,
  type AcpClientRequestHandlers,
  type AcpError,
  type AcpInitializeResult
} from "@openagentsinc/effect-acp"
import { makeAcpStdioTransport } from "@openagentsinc/effect-acp/transports"
import { computeAcpLaunchFingerprint } from "@openagentsinc/shared/antigravity-acp-helpers.ts"
import {
  registerWarmPoolEvictionTarget,
  shouldRetainIdleWarmWorkers
} from "../runtime/hostMemoryGuard.ts"

export const DEFAULT_ACP_POOL_IDLE_TTL_MS = 5 * 60 * 1000
export const DEFAULT_ACP_CONTROL_TIMEOUT_MS = 15_000
export const DEFAULT_ACP_SLOT_COOLDOWN_MS = 15 * 60 * 1000

const activeAcpWarmPools = new Set<WeakRef<AcpWarmProcessPool>>()
let globalRetainIdleWorkersPolicy: (() => boolean) | undefined

export function setGlobalAcpRetainIdleWorkersPolicy(
  policy: (() => boolean) | undefined
): void {
  globalRetainIdleWorkersPolicy = policy
}

export function listRegisteredAcpWarmPools(): ReadonlyArray<AcpWarmProcessPool> {
  const out: Array<AcpWarmProcessPool> = []
  for (const ref of activeAcpWarmPools) {
    const pool = ref.deref()
    if (!pool) {
      activeAcpWarmPools.delete(ref)
      continue
    }
    out.push(pool)
  }
  return out
}

export function evictAllIdleAcpWarmPoolsEffect(): Effect.Effect<number> {
  const pools = listRegisteredAcpWarmPools()
  if (pools.length === 0) return Effect.succeed(0)
  return Effect.forEach(pools, (pool) => pool.evictIdle(), {
    concurrency: "unbounded"
  }).pipe(Effect.map((counts) => counts.reduce((acc, n) => acc + n, 0)))
}

export interface AcpExecutableIdentity {
  readonly path: string
  readonly ino: number
  readonly size: number
  readonly mtimeMs: number
}

export interface AcpPoolLaunchSpec {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly authMode?: string | undefined
  readonly profileMode?: string | undefined
  readonly accountSlot?: string | undefined
  readonly accountSlots?: ReadonlyArray<string> | undefined
  readonly clientName?: string | undefined
  readonly clientVersion?: string | undefined
  readonly defaultTimeoutMs?: number | undefined
  readonly clientHandlers?: AcpClientRequestHandlers | undefined
}

interface PooledAcpEntry {
  readonly fingerprint: string
  readonly command: string
  readonly accountSlot?: string | undefined
  readonly executableIdentity: AcpExecutableIdentity | null
  readonly scope: Scope.Closeable
  readonly client: AcpClient
  readonly initResult: AcpInitializeResult
  activeHandlers: AcpClientRequestHandlers | undefined
  inUse: boolean
  lastUsedAtMs: number
  closed: boolean
}

export interface AcquiredAcpLease {
  readonly client: AcpClient
  readonly initResult: AcpInitializeResult
  readonly fingerprint: string
  readonly accountSlot?: string | undefined
  readonly executableIdentity: AcpExecutableIdentity | null
  /** Return healthy client to the warm pool for reuse. */
  readonly release: () => Effect.Effect<void>
  /** Destroy client & terminate subprocess immediately (used on error/abort). */
  readonly invalidate: () => Effect.Effect<void>
  /** Mark this lease's account slot / fingerprint on quota cooldown and evict warm workers. */
  readonly markCooldown: (resetsAtMs: number | null) => Effect.Effect<void>
}

export function resolveAcpExecutablePath(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string | null {
  const trimmed = command.trim()
  if (trimmed.length === 0) return null
  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep)) {
    try {
      const stat = fs.statSync(trimmed)
      return stat.isFile() ? path.resolve(trimmed) : null
    } catch {
      return null
    }
  }
  const pathVar = env["PATH"] ?? process.env["PATH"] ?? ""
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, trimmed)
    try {
      const stat = fs.statSync(candidate)
      if (stat.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK)
        return path.resolve(candidate)
      }
    } catch {
      // continue searching PATH
    }
  }
  return null
}

export function probeAcpExecutableIdentity(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): AcpExecutableIdentity | null {
  const resolved = resolveAcpExecutablePath(command, env)
  if (!resolved) return null
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) return null
    return {
      path: resolved,
      ino: stat.ino,
      size: stat.size,
      mtimeMs: stat.mtimeMs
    }
  } catch {
    return null
  }
}

export function hasAcpExecutableIdentityChanged(
  previous: AcpExecutableIdentity | null,
  current: AcpExecutableIdentity | null
): boolean {
  if (previous === null) return current !== null
  if (current === null) return true
  return (
    previous.path !== current.path ||
    previous.ino !== current.ino ||
    previous.size !== current.size ||
    previous.mtimeMs !== current.mtimeMs
  )
}

function buildDelegatingClientHandlers(
  getActive: () => AcpClientRequestHandlers | undefined
): AcpClientRequestHandlers {
  return {
    requestPermission: (params, ctx) => {
      const handler = getActive()?.requestPermission
      if (!handler) {
        return Effect.succeed({ outcome: { outcome: "cancelled" } })
      }
      return handler(params, ctx)
    },
    elicitationCreate: (params, ctx) => {
      const handler = getActive()?.elicitationCreate
      if (!handler) {
        return Effect.succeed({ action: "decline" })
      }
      return handler(params, ctx)
    },
    mcpMessage: (params, ctx) => {
      const handler = getActive()?.mcpMessage
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: mcp/message"
          })
        )
      }
      return handler(params, ctx)
    },
    fsReadTextFile: (params, ctx) => {
      const handler = getActive()?.fsReadTextFile
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: fs/read_text_file"
          })
        )
      }
      return handler(params, ctx)
    },
    fsWriteTextFile: (params, ctx) => {
      const handler = getActive()?.fsWriteTextFile
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: fs/write_text_file"
          })
        )
      }
      return handler(params, ctx)
    },
    terminalCreate: (params, ctx) => {
      const handler = getActive()?.terminalCreate
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: terminal/create"
          })
        )
      }
      return handler(params, ctx)
    },
    terminalOutput: (params, ctx) => {
      const handler = getActive()?.terminalOutput
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: terminal/output"
          })
        )
      }
      return handler(params, ctx)
    },
    terminalRelease: (params, ctx) => {
      const handler = getActive()?.terminalRelease
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: terminal/release"
          })
        )
      }
      return handler(params, ctx)
    },
    terminalWaitForExit: (params, ctx) => {
      const handler = getActive()?.terminalWaitForExit
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: terminal/wait_for_exit"
          })
        )
      }
      return handler(params, ctx)
    },
    terminalKill: (params, ctx) => {
      const handler = getActive()?.terminalKill
      if (!handler) {
        return Effect.fail(
          new AcpProtocolError({
            code: -32601,
            errorMessage: "Method not supported: terminal/kill"
          })
        )
      }
      return handler(params, ctx)
    },
    fallback: (method, params, ctx) => {
      const active = getActive()
      const customHandler = active?.custom?.[method]
      if (customHandler) {
        return customHandler(params, ctx)
      }
      if (active?.fallback) {
        return active.fallback(method, params, ctx)
      }
      return Effect.fail(
        new AcpProtocolError({
          code: -32601,
          errorMessage: `Method not found: ${method}`
        })
      )
    }
  }
}

export class AcpWarmProcessPool {
  private readonly entries: Array<PooledAcpEntry> = []
  private readonly slotCooldowns = new Map<string, number>()
  private readonly idleTtlMs: number
  private readonly maxEntries: number
  private readonly nowMs: () => number
  private readonly shouldRetainIdleWorkers: (() => boolean) | undefined
  private readonly selfRef: WeakRef<AcpWarmProcessPool>
  private readonly unregisterMemoryGuard: () => void

  constructor(
    options: {
      readonly idleTtlMs?: number | undefined
      readonly maxEntries?: number | undefined
      readonly nowMs?: (() => number) | undefined
      readonly shouldRetainIdleWorkers?: (() => boolean) | undefined
    } = {}
  ) {
    this.idleTtlMs = Math.max(1_000, options.idleTtlMs ?? DEFAULT_ACP_POOL_IDLE_TTL_MS)
    this.maxEntries = Math.max(1, options.maxEntries ?? 4)
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.shouldRetainIdleWorkers = options.shouldRetainIdleWorkers
    this.selfRef = new WeakRef(this)
    activeAcpWarmPools.add(this.selfRef)
    this.unregisterMemoryGuard = registerWarmPoolEvictionTarget({
      evictIdle: () => this.evictIdle(),
      getIdleCount: () => this.getIdleCount()
    })
  }

  private canKeepIdleWorker(): boolean {
    if (this.shouldRetainIdleWorkers) {
      return this.shouldRetainIdleWorkers()
    }
    if (globalRetainIdleWorkersPolicy) {
      return globalRetainIdleWorkersPolicy()
    }
    return shouldRetainIdleWarmWorkers()
  }

  private closeEntry(entry: PooledAcpEntry): Effect.Effect<void> {
    if (entry.closed) return Effect.void
    entry.closed = true
    entry.activeHandlers = undefined
    const idx = this.entries.indexOf(entry)
    if (idx >= 0) this.entries.splice(idx, 1)
    return Scope.close(entry.scope, Exit.void).pipe(Effect.catchDefect(() => Effect.void))
  }

  private pruneExpiredCooldowns(now: number): void {
    for (const [key, untilMs] of this.slotCooldowns.entries()) {
      if (untilMs <= now) {
        this.slotCooldowns.delete(key)
      }
    }
  }

  isSlotInCooldown(slotOrFingerprint: string, now: number = this.nowMs()): boolean {
    this.pruneExpiredCooldowns(now)
    const until = this.slotCooldowns.get(slotOrFingerprint)
    return until !== undefined && now < until
  }

  getSlotCooldownUntilMs(slotOrFingerprint: string, now: number = this.nowMs()): number | null {
    this.pruneExpiredCooldowns(now)
    return this.slotCooldowns.get(slotOrFingerprint) ?? null
  }

  markQuotaCooldown(
    slotOrFingerprint: string,
    resetsAtMs: number | null,
    fallbackDurationMs: number = DEFAULT_ACP_SLOT_COOLDOWN_MS
  ): Effect.Effect<void> {
    const now = this.nowMs()
    const untilMs =
      resetsAtMs !== null && Number.isFinite(resetsAtMs) && resetsAtMs > now
        ? resetsAtMs
        : now + Math.max(1_000, fallbackDurationMs)
    this.slotCooldowns.set(slotOrFingerprint, untilMs)
    const matching = this.entries.filter(
      (e) =>
        !e.closed &&
        (e.accountSlot === slotOrFingerprint || e.fingerprint === slotOrFingerprint)
    )
    return Effect.forEach(matching, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.asVoid)
  }

  reapIdle(nowMs: number = this.nowMs()): Effect.Effect<number> {
    this.pruneExpiredCooldowns(nowMs)
    const expired = this.entries.filter(
      (e) => !e.inUse && !e.closed && nowMs - e.lastUsedAtMs >= this.idleTtlMs
    )
    return Effect.forEach(expired, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.as(expired.length))
  }

  /**
   * Immediately evict all warm idle (`!inUse`) worker processes under host memory pressure (`#15044`),
   * leaving all active `inUse` foreground/delegate leases untouched.
   */
  evictIdle(): Effect.Effect<number> {
    const idle = this.entries.filter((e) => !e.inUse && !e.closed)
    if (idle.length === 0) return Effect.succeed(0)
    return Effect.forEach(idle, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.as(idle.length))
  }

  getIdleCount(): number {
    return this.entries.filter((e) => !e.inUse && !e.closed).length
  }

  getInUseCount(): number {
    return this.entries.filter((e) => e.inUse && !e.closed).length
  }

  private resolveTargetSlotAndEnv(
    spec: AcpPoolLaunchSpec,
    now: number
  ): {
    readonly selectedSlot: string | undefined
    readonly effectiveEnv: Readonly<Record<string, string | undefined>>
  } {
    this.pruneExpiredCooldowns(now)
    const explicitSlots = (spec.accountSlots ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    if (explicitSlots.length > 0) {
      const healthySlot = explicitSlots.find((slot) => !this.isSlotInCooldown(slot, now))
      const chosenSlot = healthySlot ?? explicitSlots[0]!
      return {
        selectedSlot: chosenSlot,
        effectiveEnv: {
          ...spec.env,
          AGY_ACCOUNT: chosenSlot
        }
      }
    }

    const singleSlot = spec.accountSlot?.trim() || spec.env["AGY_ACCOUNT"]?.trim() || undefined
    return {
      selectedSlot: singleSlot,
      effectiveEnv: singleSlot ? { ...spec.env, AGY_ACCOUNT: singleSlot } : spec.env
    }
  }

  acquire(spec: AcpPoolLaunchSpec): Effect.Effect<AcquiredAcpLease, AcpError> {
    const self = this
    return Effect.gen(function* () {
      const now = self.nowMs()
      yield* self.reapIdle(now)

      const { selectedSlot, effectiveEnv } = self.resolveTargetSlotAndEnv(spec, now)
      const currentIdentity = probeAcpExecutableIdentity(spec.command, effectiveEnv)

      // Evict any warm idle worker for this command whose on-disk executable `(ino, mtimeMs, size)` changed.
      const staleBinaryEntries = self.entries.filter(
        (e) =>
          !e.inUse &&
          !e.closed &&
          e.command === spec.command &&
          hasAcpExecutableIdentityChanged(e.executableIdentity, currentIdentity)
      )
      if (staleBinaryEntries.length > 0) {
        yield* Effect.forEach(staleBinaryEntries, (entry) => self.closeEntry(entry), {
          concurrency: "unbounded"
        })
      }

      const fingerprint = computeAcpLaunchFingerprint({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: effectiveEnv
      })

      const cooldownKey = selectedSlot ?? fingerprint
      const reusable = self.entries.find(
        (e) =>
          e.fingerprint === fingerprint &&
          !e.inUse &&
          !e.closed &&
          !self.isSlotInCooldown(cooldownKey, now)
      )
      if (reusable) {
        reusable.activeHandlers = spec.clientHandlers
        reusable.inUse = true
        reusable.lastUsedAtMs = now
        return {
          client: reusable.client,
          initResult: reusable.initResult,
          fingerprint,
          accountSlot: reusable.accountSlot,
          executableIdentity: reusable.executableIdentity,
          release: () =>
            Effect.suspend(() => {
              reusable.activeHandlers = undefined
              reusable.inUse = false
              reusable.lastUsedAtMs = self.nowMs()
              if (!self.canKeepIdleWorker()) {
                return self.closeEntry(reusable)
              }
              return Effect.void
            }),
          invalidate: () => self.closeEntry(reusable),
          markCooldown: (resetsAtMs) => self.markQuotaCooldown(cooldownKey, resetsAtMs)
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
      let entryRef: PooledAcpEntry | undefined
      const delegatingHandlers = buildDelegatingClientHandlers(() => entryRef?.activeHandlers)

      const setup = Effect.gen(function* () {
        const transport = yield* makeAcpStdioTransport({
          command: spec.command,
          args: spec.args,
          cwd: spec.cwd,
          env: effectiveEnv,
          exactEnv: true,
          ignoreNonJsonLines: true
        })
        const client = yield* makeAcpClient(transport, {
          defaultTimeoutMs: spec.defaultTimeoutMs ?? DEFAULT_ACP_CONTROL_TIMEOUT_MS,
          clientHandlers: delegatingHandlers,
          onTransportClosed: () =>
            Effect.sync(() => {
              if (entryRef && !entryRef.closed) {
                entryRef.closed = true
                entryRef.activeHandlers = undefined
                const idx = self.entries.indexOf(entryRef)
                if (idx >= 0) self.entries.splice(idx, 1)
              }
            })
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
        command: spec.command,
        accountSlot: selectedSlot,
        executableIdentity: currentIdentity,
        scope,
        client,
        initResult,
        activeHandlers: spec.clientHandlers,
        inUse: true,
        lastUsedAtMs: self.nowMs(),
        closed: false
      }
      entryRef = entry
      self.entries.push(entry)

      return {
        client,
        initResult,
        fingerprint,
        accountSlot: selectedSlot,
        executableIdentity: currentIdentity,
        release: () =>
          Effect.suspend(() => {
            entry.activeHandlers = undefined
            entry.inUse = false
            entry.lastUsedAtMs = self.nowMs()
            if (!self.canKeepIdleWorker()) {
              return self.closeEntry(entry)
            }
            return Effect.void
          }),
        invalidate: () => self.closeEntry(entry),
        markCooldown: (resetsAtMs) => self.markQuotaCooldown(cooldownKey, resetsAtMs)
      }
    })
  }

  getActiveCount(): number {
    return this.entries.filter((e) => !e.closed).length
  }

  disposeAll(): Effect.Effect<void> {
    activeAcpWarmPools.delete(this.selfRef)
    this.unregisterMemoryGuard()
    const snapshot = [...this.entries]
    return Effect.forEach(snapshot, (entry) => this.closeEntry(entry), {
      concurrency: "unbounded"
    }).pipe(Effect.asVoid)
  }
}
