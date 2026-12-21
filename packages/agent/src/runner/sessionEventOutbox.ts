// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Effect, FileSystem, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { RunnerOutboxEvent, RunnerPendingRequest } from "./runnerTypes.ts"

const MAX_HANDLED_IDS_PER_SESSION = 512

export function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "EPERM") {
      return true
    }
    return false
  }
}

interface OutboxMetaFile {
  readonly runnerId: string
  readonly pid: number
  readonly version: string
  readonly createdAtMs: number
  adoptedByRunnerId?: string | null
  adoptedAtMs?: number | null
  drainedAtMs?: number | null
}

interface OutboxAckFile {
  ackedSeq: number
}

const writeJsonAtomicOutboxEffect = (
  filePath: string,
  value: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const dir = p.dirname(filePath)
    yield* fileSys.makeDirectory(dir, { recursive: true, mode: 0o700 })
    const tmp = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
    yield* fileSys.writeFileString(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    yield* fileSys.rename(tmp, filePath)
  })

const readJsonSafeOutboxEffect = <T>(
  filePath: string
): Effect.Effect<T | null, never, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const exists = yield* fileSys.exists(filePath).pipe(Effect.orElseSucceed(() => false))
    if (!exists) return null
    const raw = yield* fileSys.readFileString(filePath, "utf8").pipe(
      Effect.catch((err) => {
        recordNonFatalError("sessionEventOutbox", err, `read:${filePath}`)
        return Effect.succeed<string | null>(null)
      })
    )
    if (raw === null) return null
    try {
      return JSON.parse(raw) as T
    } catch (err) {
      recordNonFatalError("sessionEventOutbox", err, `parse:${filePath}`)
      return null
    }
  })

function writeJsonAtomic(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    recordNonFatalError("sessionEventOutbox", err, `read:${filePath}`)
    return null
  }
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    recordNonFatalError("sessionEventOutbox", err, `parse:${filePath}`)
    return null
  }
}

export class SessionEventOutbox {
  readonly outboxRoot: string
  readonly runnerId: string
  readonly runnerDir: string
  private readonly eventsPath: string
  private readonly ackPath: string
  private readonly metaPath: string
  private readonly pendingPath: string
  private nextSeq = 1
  private ackedSeq = 0
  private readonly pendingRequests = new Map<string, RunnerPendingRequest>()

  constructor(opts: {
    readonly outboxRoot: string
    readonly runnerId: string
    readonly pid: number
    readonly version: string
  }) {
    this.outboxRoot = path.resolve(opts.outboxRoot)
    this.runnerId = opts.runnerId
    this.runnerDir = path.join(this.outboxRoot, opts.runnerId)
    fs.mkdirSync(this.runnerDir, { recursive: true, mode: 0o700 })
    this.eventsPath = path.join(this.runnerDir, "events.ndjson")
    this.ackPath = path.join(this.runnerDir, "acked.json")
    this.metaPath = path.join(this.runnerDir, "meta.json")
    this.pendingPath = path.join(this.runnerDir, "pending-requests.json")

    const existingAck = readJsonSafe<OutboxAckFile>(this.ackPath)
    if (existingAck && typeof existingAck.ackedSeq === "number") {
      this.ackedSeq = existingAck.ackedSeq
    }

    const existingEvents = this.readAllEventsFromDisk()
    for (const ev of existingEvents) {
      if (ev.seq >= this.nextSeq) this.nextSeq = ev.seq + 1
    }

    const savedPending = readJsonSafe<ReadonlyArray<RunnerPendingRequest>>(this.pendingPath)
    if (Array.isArray(savedPending)) {
      for (const req of savedPending) {
        if (req && typeof req.requestId === "string") {
          this.pendingRequests.set(req.requestId, req)
        }
      }
    }

    const existingMeta = readJsonSafe<OutboxMetaFile>(this.metaPath)
    writeJsonAtomic(this.metaPath, {
      runnerId: opts.runnerId,
      pid: opts.pid,
      version: opts.version,
      createdAtMs: existingMeta?.createdAtMs ?? Date.now(),
      adoptedByRunnerId: existingMeta?.adoptedByRunnerId ?? null,
      adoptedAtMs: existingMeta?.adoptedAtMs ?? null,
      drainedAtMs: existingMeta?.drainedAtMs ?? null
    } satisfies OutboxMetaFile)
  }

  readAllEventsFromDiskEffect(): Effect.Effect<
    Array<RunnerOutboxEvent>,
    PlatformError.PlatformError,
    FileSystem.FileSystem
  > {
    return Effect.gen({ self: this }, function* () {
      const fileSys = yield* FileSystem.FileSystem
      const exists = yield* fileSys.exists(this.eventsPath).pipe(Effect.orElseSucceed(() => false))
      if (!exists) return []
      const raw = yield* fileSys.readFileString(this.eventsPath, "utf8")
      const out: Array<RunnerOutboxEvent> = []
      for (const line of raw.split("\n")) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          out.push(JSON.parse(trimmed) as RunnerOutboxEvent)
        } catch (err) {
          // skip truncated trailing line if crashed mid-write
          recordNonFatalError("sessionEventOutbox", err, "parse-event-line")
        }
      }
      return out
    })
  }

  private readAllEventsFromDisk(): Array<RunnerOutboxEvent> {
    if (!fs.existsSync(this.eventsPath)) return []
    let raw: string
    try {
      raw = fs.readFileSync(this.eventsPath, "utf8")
    } catch (err) {
      recordNonFatalError("sessionEventOutbox", err, `read-events:${this.eventsPath}`)
      return []
    }
    const out: Array<RunnerOutboxEvent> = []
    for (const line of raw.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        out.push(JSON.parse(trimmed) as RunnerOutboxEvent)
      } catch (err) {
        recordNonFatalError("sessionEventOutbox", err, "parse-event-line")
      }
    }
    return out
  }

  appendEventEffect(input: {
    readonly sessionId: string
    readonly kind: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly eventId?: string | undefined
    readonly timestampMs?: number | undefined
  }): Effect.Effect<RunnerOutboxEvent, PlatformError.PlatformError, FileSystem.FileSystem> {
    return Effect.gen({ self: this }, function* () {
      const fileSys = yield* FileSystem.FileSystem
      const ev: RunnerOutboxEvent = {
        seq: this.nextSeq++,
        eventId: input.eventId ?? randomUUID(),
        runnerId: this.runnerId,
        sessionId: input.sessionId,
        timestampMs: input.timestampMs ?? Date.now(),
        kind: input.kind,
        payload: input.payload
      }
      yield* fileSys.writeFileString(this.eventsPath, `${JSON.stringify(ev)}\n`, {
        flag: "a",
        mode: 0o600
      })
      return ev
    })
  }

  appendEvent(input: {
    readonly sessionId: string
    readonly kind: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly eventId?: string | undefined
    readonly timestampMs?: number | undefined
  }): RunnerOutboxEvent {
    const ev: RunnerOutboxEvent = {
      seq: this.nextSeq++,
      eventId: input.eventId ?? randomUUID(),
      runnerId: this.runnerId,
      sessionId: input.sessionId,
      timestampMs: input.timestampMs ?? Date.now(),
      kind: input.kind,
      payload: input.payload
    }
    fs.writeFileSync(this.eventsPath, `${JSON.stringify(ev)}\n`, {
      encoding: "utf8",
      flag: "a",
      mode: 0o600
    })
    return ev
  }

  ackUpToSeq(seq: number): void {
    if (seq <= this.ackedSeq) return
    this.ackedSeq = seq
    writeJsonAtomic(this.ackPath, { ackedSeq: this.ackedSeq } satisfies OutboxAckFile)
  }

  getUnackedEvents(sessionId?: string): Array<RunnerOutboxEvent> {
    return this.readAllEventsFromDisk().filter(
      (ev) => ev.seq > this.ackedSeq && (sessionId === undefined || ev.sessionId === sessionId)
    )
  }

  getPendingCount(sessionId?: string): number {
    return this.getUnackedEvents(sessionId).length
  }

  recordPendingRequest(req: RunnerPendingRequest): void {
    this.pendingRequests.set(req.requestId, req)
    this.persistPendingRequests()
  }

  resolvePendingRequest(requestId: string): RunnerPendingRequest | undefined {
    const existing = this.pendingRequests.get(requestId)
    if (!existing) return undefined
    this.pendingRequests.delete(requestId)
    this.persistPendingRequests()
    return existing
  }

  getPendingRequests(sessionId?: string): Array<RunnerPendingRequest> {
    const all = Array.from(this.pendingRequests.values())
    return sessionId === undefined ? all : all.filter((r) => r.sessionId === sessionId)
  }

  markDrained(): void {
    const existing = readJsonSafe<OutboxMetaFile>(this.metaPath)
    if (!existing) return
    writeJsonAtomic(this.metaPath, {
      ...existing,
      drainedAtMs: Date.now()
    })
  }

  private persistPendingRequests(): void {
    writeJsonAtomic(this.pendingPath, Array.from(this.pendingRequests.values()))
  }
}

/**
 * Effectful `FileSystem` + `Path` version of `denyStaleToolApprovalsOnRecovery` (#14580).
 */
export function denyStaleToolApprovalsOnRecoveryEffect(opts: {
  readonly outboxRoot: string
  readonly ownRunnerId: string
  readonly targetOutbox: SessionEventOutbox
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): Effect.Effect<number, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const isAlive = opts.isPidAlive ?? defaultIsProcessAlive
    if (!(yield* fileSys.exists(opts.outboxRoot).pipe(Effect.orElseSucceed(() => false)))) {
      return 0
    }
    const entries = yield* fileSys.readDirectory(opts.outboxRoot)
    let deniedCount = 0
    for (const name of entries) {
      if (name === opts.ownRunnerId) continue
      const dir = p.join(opts.outboxRoot, name)
      const info = yield* fileSys.stat(dir).pipe(Effect.orElseSucceed(() => null))
      if (!info || info.type !== "Directory") continue
      const meta = yield* readJsonSafeOutboxEffect<OutboxMetaFile>(p.join(dir, "meta.json"))
      if (!meta || isAlive(meta.pid)) continue
      const pendingPath = p.join(dir, "pending-requests.json")
      const pending =
        yield* readJsonSafeOutboxEffect<ReadonlyArray<RunnerPendingRequest>>(pendingPath)
      if (!Array.isArray(pending) || pending.length === 0) continue
      for (const req of pending) {
        yield* opts.targetOutbox.appendEventEffect({
          sessionId: req.sessionId,
          kind: "stale_request_denied",
          payload: {
            requestId: req.requestId,
            requestKind: req.kind,
            decision: "deny",
            reason: "runner_exited_before_response"
          }
        })
        deniedCount += 1
      }
      yield* writeJsonAtomicOutboxEffect(pendingPath, [])
    }
    return deniedCount
  })
}

/**
 * Auto-denies any pending pre-crash tool approvals or questions left behind by exited
 * runners so reconnecting UI sessions never block on orphaned prompts.
 */
export function denyStaleToolApprovalsOnRecovery(opts: {
  readonly outboxRoot: string
  readonly ownRunnerId: string
  readonly targetOutbox: SessionEventOutbox
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): number {
  const isAlive = opts.isPidAlive ?? defaultIsProcessAlive
  if (!fs.existsSync(opts.outboxRoot)) return 0
  let entries: Array<string>
  try {
    entries = fs.readdirSync(opts.outboxRoot)
  } catch {
    return 0
  }
  let deniedCount = 0
  for (const name of entries) {
    if (name === opts.ownRunnerId) continue
    const dir = path.join(opts.outboxRoot, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const meta = readJsonSafe<OutboxMetaFile>(path.join(dir, "meta.json"))
    if (!meta || isAlive(meta.pid)) continue
    const pendingPath = path.join(dir, "pending-requests.json")
    const pending = readJsonSafe<ReadonlyArray<RunnerPendingRequest>>(pendingPath)
    if (!Array.isArray(pending) || pending.length === 0) continue
    for (const req of pending) {
      opts.targetOutbox.appendEvent({
        sessionId: req.sessionId,
        kind: "stale_request_denied",
        payload: {
          requestId: req.requestId,
          requestKind: req.kind,
          decision: "deny",
          reason: "runner_exited_before_response"
        }
      })
      deniedCount += 1
    }
    writeJsonAtomic(pendingPath, [])
  }
  return deniedCount
}

/**
 * Effectful `FileSystem` + `Path` version of `mergeAdoptedOutboxes` (#14580).
 */
export function mergeAdoptedOutboxesEffect(opts: {
  readonly outboxRoot: string
  readonly ownRunnerId: string
  readonly targetOutbox: SessionEventOutbox
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): Effect.Effect<
  Array<RunnerOutboxEvent>,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const isAlive = opts.isPidAlive ?? defaultIsProcessAlive
    if (!(yield* fileSys.exists(opts.outboxRoot).pipe(Effect.orElseSucceed(() => false)))) {
      return []
    }
    const candidates: Array<{
      readonly dir: string
      readonly metaPath: string
      readonly meta: OutboxMetaFile
      readonly events: Array<RunnerOutboxEvent>
    }> = []

    const entries = yield* fileSys.readDirectory(opts.outboxRoot)
    for (const name of entries) {
      if (name === opts.ownRunnerId) continue
      const dir = p.join(opts.outboxRoot, name)
      const info = yield* fileSys.stat(dir).pipe(Effect.orElseSucceed(() => null))
      if (!info || info.type !== "Directory") continue
      const metaPath = p.join(dir, "meta.json")
      const meta = yield* readJsonSafeOutboxEffect<OutboxMetaFile>(metaPath)
      if (!meta || meta.adoptedByRunnerId) continue
      if (isAlive(meta.pid) && !meta.drainedAtMs) continue

      const ack =
        (yield* readJsonSafeOutboxEffect<OutboxAckFile>(p.join(dir, "acked.json")))?.ackedSeq ?? 0
      const eventsPath = p.join(dir, "events.ndjson")
      const unacked: Array<RunnerOutboxEvent> = []
      if (yield* fileSys.exists(eventsPath).pipe(Effect.orElseSucceed(() => false))) {
        const raw = yield* fileSys.readFileString(eventsPath, "utf8")
        for (const line of raw.split("\n")) {
          const trimmed = line.trim()
          if (!trimmed) continue
          try {
            const parsed = JSON.parse(trimmed) as RunnerOutboxEvent
            if (parsed.seq > ack) unacked.push(parsed)
          } catch (err) {
            recordNonFatalError("sessionEventOutbox", err, "parse-adopted-event-line")
          }
        }
      }
      candidates.push({ dir, metaPath, meta, events: unacked })
    }

    candidates.sort((a, b) => a.meta.createdAtMs - b.meta.createdAtMs)
    const adopted: Array<RunnerOutboxEvent> = []
    for (const item of candidates) {
      for (const ev of item.events) {
        const appended = yield* opts.targetOutbox.appendEventEffect({
          sessionId: ev.sessionId,
          kind: ev.kind,
          payload: ev.payload,
          eventId: ev.eventId,
          timestampMs: ev.timestampMs
        })
        adopted.push(appended)
      }
      yield* writeJsonAtomicOutboxEffect(item.metaPath, {
        ...item.meta,
        adoptedByRunnerId: opts.ownRunnerId,
        adoptedAtMs: Date.now()
      })
    }
    return adopted
  })
}

/**
 * Adopts unacknowledged session events from sibling runner outboxes whose processes have
 * exited (for example, a superseded runner that finished draining in the background).
 */
export function mergeAdoptedOutboxes(opts: {
  readonly outboxRoot: string
  readonly ownRunnerId: string
  readonly targetOutbox: SessionEventOutbox
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): Array<RunnerOutboxEvent> {
  const isAlive = opts.isPidAlive ?? defaultIsProcessAlive
  if (!fs.existsSync(opts.outboxRoot)) return []
  let entries: Array<string>
  try {
    entries = fs.readdirSync(opts.outboxRoot)
  } catch {
    return []
  }
  const candidates: Array<{
    readonly dir: string
    readonly metaPath: string
    readonly meta: OutboxMetaFile
    readonly events: Array<RunnerOutboxEvent>
  }> = []

  for (const name of entries) {
    if (name === opts.ownRunnerId) continue
    const dir = path.join(opts.outboxRoot, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const metaPath = path.join(dir, "meta.json")
    const meta = readJsonSafe<OutboxMetaFile>(metaPath)
    if (!meta || meta.adoptedByRunnerId) continue
    if (isAlive(meta.pid) && !meta.drainedAtMs) continue

    const ack = readJsonSafe<OutboxAckFile>(path.join(dir, "acked.json"))?.ackedSeq ?? 0
    const eventsPath = path.join(dir, "events.ndjson")
    const unacked: Array<RunnerOutboxEvent> = []
    if (fs.existsSync(eventsPath)) {
      try {
        const raw = fs.readFileSync(eventsPath, "utf8")
        for (const line of raw.split("\n")) {
          const trimmed = line.trim()
          if (!trimmed) continue
          try {
            const parsed = JSON.parse(trimmed) as RunnerOutboxEvent
            if (parsed.seq > ack) unacked.push(parsed)
          } catch (err) {
            recordNonFatalError("sessionEventOutbox", err, "parse-adopted-event-line")
          }
        }
      } catch (err) {
        recordNonFatalError("sessionEventOutbox", err, `read-adopted:${eventsPath}`)
      }
    }
    candidates.push({ dir, metaPath, meta, events: unacked })
  }

  candidates.sort((a, b) => a.meta.createdAtMs - b.meta.createdAtMs)
  const adopted: Array<RunnerOutboxEvent> = []
  for (const item of candidates) {
    for (const ev of item.events) {
      adopted.push(
        opts.targetOutbox.appendEvent({
          sessionId: ev.sessionId,
          kind: ev.kind,
          payload: ev.payload,
          eventId: ev.eventId,
          timestampMs: ev.timestampMs
        })
      )
    }
    writeJsonAtomic(item.metaPath, {
      ...item.meta,
      adoptedByRunnerId: opts.ownRunnerId,
      adoptedAtMs: Date.now()
    })
  }
  return adopted
}

export class HandledMessagesLedger {
  private readonly rootDir: string
  private readonly cache = new Map<string, Array<string>>()

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir)
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
  }

  private filePathFor(sessionId: string): string {
    const safe = Buffer.from(sessionId, "utf8").toString("base64url")
    return path.join(this.rootDir, `${safe}.json`)
  }

  loaded(sessionId: string): ReadonlyArray<string> {
    const existing = this.cache.get(sessionId)
    if (existing) return existing
    const onDisk = readJsonSafe<ReadonlyArray<string>>(this.filePathFor(sessionId))
    const list = Array.isArray(onDisk)
      ? onDisk.filter((x): x is string => typeof x === "string")
      : []
    this.cache.set(sessionId, list)
    return list
  }

  hasHandled(sessionId: string, messageId: string): boolean {
    return this.loaded(sessionId).includes(messageId)
  }

  markHandled(sessionId: string, messageId: string): boolean {
    const list = [...this.loaded(sessionId)]
    if (list.includes(messageId)) return false
    list.push(messageId)
    const bounded =
      list.length > MAX_HANDLED_IDS_PER_SESSION
        ? list.slice(list.length - MAX_HANDLED_IDS_PER_SESSION)
        : list
    this.cache.set(sessionId, bounded)
    writeJsonAtomic(this.filePathFor(sessionId), bounded)
    return true
  }
}
