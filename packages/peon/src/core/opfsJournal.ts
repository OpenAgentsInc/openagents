// Peon Append-Only CRC32C OPFS Session Journal + 64 KiB Snapshots + 300 ms Draft Autosave (M1).
// Adopts vercel-labs/fx L1/L2 journal durability invariants on browser OPFS (with in-memory
// fallback for Safari Private Browsing & Vitest/Node):
//   - Every JSONL line is framed with canonical CRC32C (`crc: "<8-hex>"`) over payload JSON.
//   - Torn trailing lines on crash/reload are cleanly truncated without losing prior turns.
//   - Ambiguous in-flight tool calls on crash recovery NEVER auto-rerun non-idempotent tools
//     (`idempotent: false`); instead they emit an explicit interrupted tool record.

export interface PeonStorageAdapter {
  readText(relPath: string): Promise<string | null>
  writeText(relPath: string, content: string): Promise<void>
  appendText(relPath: string, chunk: string): Promise<void>
  readBytes(relPath: string): Promise<Uint8Array | null>
  writeBytes(relPath: string, bytes: Uint8Array): Promise<void>
  deletePath(relPath: string): Promise<void>
  listDir(relPath: string): Promise<ReadonlyArray<string>>
}

const textEnc = new TextEncoder()
const textDec = new TextDecoder("utf-8", { fatal: false })

// Standard Castagnoli CRC32C table (matches fx L1 log.jsonl framing).
const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let crc = i
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1
    }
    table[i] = crc >>> 0
  }
  return table
})()

export function crc32cHex(input: string): string {
  const bytes = textEnc.encode(input)
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32C_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0")
}

export class MemoryStorageAdapter implements PeonStorageAdapter {
  private readonly files = new Map<string, Uint8Array>()

  private norm(p: string): string {
    return p.replace(/^\/+/, "").replace(/\/+/g, "/")
  }

  async readText(relPath: string): Promise<string | null> {
    const b = this.files.get(this.norm(relPath))
    return b ? textDec.decode(b) : null
  }

  async writeText(relPath: string, content: string): Promise<void> {
    this.files.set(this.norm(relPath), textEnc.encode(content))
  }

  async appendText(relPath: string, chunk: string): Promise<void> {
    const key = this.norm(relPath)
    const prev = this.files.get(key)
    const add = textEnc.encode(chunk)
    if (!prev) {
      this.files.set(key, add)
      return
    }
    const merged = new Uint8Array(prev.byteLength + add.byteLength)
    merged.set(prev, 0)
    merged.set(add, prev.byteLength)
    this.files.set(key, merged)
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const b = this.files.get(this.norm(relPath))
    return b ? b.slice() : null
  }

  async writeBytes(relPath: string, bytes: Uint8Array): Promise<void> {
    this.files.set(this.norm(relPath), bytes.slice())
  }

  async deletePath(relPath: string): Promise<void> {
    const prefix = this.norm(relPath)
    this.files.delete(prefix)
    const dirPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`
    for (const k of Array.from(this.files.keys())) {
      if (k.startsWith(dirPrefix)) this.files.delete(k)
    }
  }

  async listDir(relPath: string): Promise<ReadonlyArray<string>> {
    const norm = this.norm(relPath)
    const dirPrefix = norm === "" ? "" : norm.endsWith("/") ? norm : `${norm}/`
    const names = new Set<string>()
    for (const k of this.files.keys()) {
      if (!k.startsWith(dirPrefix)) continue
      const rest = k.slice(dirPrefix.length)
      const seg = rest.split("/")[0]
      if (seg) names.add(seg)
    }
    return Array.from(names).sort()
  }
}

export class OpfsStorageAdapter implements PeonStorageAdapter {
  private rootPromise: Promise<FileSystemDirectoryHandle> | null = null

  private async getRoot(): Promise<FileSystemDirectoryHandle> {
    if (!this.rootPromise) {
      this.rootPromise = navigator.storage.getDirectory()
    }
    return this.rootPromise
  }

  private splitPath(relPath: string): { readonly dirs: ReadonlyArray<string>; readonly file: string } {
    const parts = relPath
      .replace(/^\/+/, "")
      .split("/")
      .filter((p) => p.length > 0 && p !== ".")
    if (parts.length === 0 || parts.some((p) => p === "..")) {
      throw new Error(`Invalid OPFS path: ${relPath}`)
    }
    return { dirs: parts.slice(0, -1), file: parts[parts.length - 1]! }
  }

  private async resolveDir(
    dirs: ReadonlyArray<string>,
    create: boolean
  ): Promise<FileSystemDirectoryHandle | null> {
    let dir = await this.getRoot()
    for (const seg of dirs) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create })
      } catch {
        return null
      }
    }
    return dir
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const { dirs, file } = this.splitPath(relPath)
    const dir = await this.resolveDir(dirs, false)
    if (!dir) return null
    try {
      const fh = await dir.getFileHandle(file, { create: false })
      const f = await fh.getFile()
      return new Uint8Array(await f.arrayBuffer())
    } catch {
      return null
    }
  }

  async writeBytes(relPath: string, bytes: Uint8Array): Promise<void> {
    const { dirs, file } = this.splitPath(relPath)
    const dir = await this.resolveDir(dirs, true)
    if (!dir) throw new Error(`Failed to create OPFS directory for ${relPath}`)
    const fh = await dir.getFileHandle(file, { create: true })
    const writable = await fh.createWritable()
    try {
      await writable.write(bytes as unknown as BufferSource)
    } finally {
      await writable.close()
    }
  }

  async readText(relPath: string): Promise<string | null> {
    const b = await this.readBytes(relPath)
    return b ? textDec.decode(b) : null
  }

  async writeText(relPath: string, content: string): Promise<void> {
    await this.writeBytes(relPath, textEnc.encode(content))
  }

  async appendText(relPath: string, chunk: string): Promise<void> {
    const prev = await this.readBytes(relPath)
    const add = textEnc.encode(chunk)
    if (!prev) {
      await this.writeBytes(relPath, add)
      return
    }
    const merged = new Uint8Array(prev.byteLength + add.byteLength)
    merged.set(prev, 0)
    merged.set(add, prev.byteLength)
    await this.writeBytes(relPath, merged)
  }

  async deletePath(relPath: string): Promise<void> {
    const { dirs, file } = this.splitPath(relPath)
    const dir = await this.resolveDir(dirs, false)
    if (!dir) return
    try {
      await dir.removeEntry(file, { recursive: true })
    } catch {
      // Ignore missing entry
    }
  }

  async listDir(relPath: string): Promise<ReadonlyArray<string>> {
    const parts = relPath
      .replace(/^\/+/, "")
      .split("/")
      .filter((p) => p.length > 0 && p !== ".")
    const dir = await this.resolveDir(parts, false)
    if (!dir) return []
    const names: string[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const [name] of (dir as any).entries()) {
      names.push(String(name))
    }
    return names.sort()
  }
}

export function createDefaultStorageAdapter(): PeonStorageAdapter {
  if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.getDirectory === "function") {
    return new OpfsStorageAdapter()
  }
  return new MemoryStorageAdapter()
}

export type PeonJournalKind =
  | "turn_started"
  | "tool_intent"
  | "tool_result"
  | "assistant_delta"
  | "turn_committed"
  | "turn_interrupted"
  | "pinned_rule"

export interface PeonJournalEntry {
  readonly v: 1
  readonly seq: number
  readonly ts: number
  readonly kind: PeonJournalKind
  readonly turnId: string
  readonly data: Record<string, unknown>
}

interface PeonJournalFrame extends PeonJournalEntry {
  readonly crc: string
}

export interface PeonRecoveredSession {
  readonly sessionId: string
  readonly entries: ReadonlyArray<PeonJournalEntry>
  readonly lastSeq: number
  readonly truncatedCorruptTailLines: number
  readonly ambiguousNonIdempotentTools: ReadonlyArray<{
    readonly callId: string
    readonly toolName: string
    readonly turnId: string
  }>
  readonly replayableIdempotentTools: ReadonlyArray<{
    readonly callId: string
    readonly toolName: string
    readonly turnId: string
    readonly args: Record<string, unknown>
  }>
  readonly pinnedRules: ReadonlyArray<string>
  readonly draft: string
}

export const SNAPSHOT_EVERY_BYTES = 65_536

export class PeonSessionJournal {
  readonly sessionId: string
  private readonly storage: PeonStorageAdapter
  private seq = 0
  private bytesSinceSnapshot = 0
  private entries: PeonJournalEntry[] = []

  constructor(sessionId: string, storage: PeonStorageAdapter) {
    this.sessionId = sessionId
    this.storage = storage
  }

  private logPath(): string {
    return `peon-sessions/${this.sessionId}/log.jsonl`
  }

  private snapshotPath(): string {
    return `peon-sessions/${this.sessionId}/snapshot.json`
  }

  private draftPath(): string {
    return `peon-sessions/${this.sessionId}/draft.json`
  }

  async append(
    kind: PeonJournalKind,
    turnId: string,
    data: Record<string, unknown>,
    nowMs = Date.now()
  ): Promise<PeonJournalEntry> {
    this.seq += 1
    const entry: PeonJournalEntry = {
      v: 1,
      seq: this.seq,
      ts: nowMs,
      kind,
      turnId,
      data
    }
    const body = JSON.stringify(entry)
    const frame: PeonJournalFrame = { ...entry, crc: crc32cHex(body) }
    const line = `${JSON.stringify(frame)}\n`
    await this.storage.appendText(this.logPath(), line)
    this.entries.push(entry)
    this.bytesSinceSnapshot += line.length
    if (this.bytesSinceSnapshot >= SNAPSHOT_EVERY_BYTES || kind === "turn_committed") {
      await this.writeSnapshot()
    }
    return entry
  }

  async writeSnapshot(): Promise<void> {
    await this.storage.writeText(
      this.snapshotPath(),
      JSON.stringify({ v: 1, lastSeq: this.seq, entries: this.entries })
    )
    this.bytesSinceSnapshot = 0
  }

  async saveDraft(text: string, nowMs = Date.now()): Promise<void> {
    await this.storage.writeText(
      this.draftPath(),
      JSON.stringify({ v: 1, updatedMs: nowMs, text })
    )
  }

  async loadDraft(): Promise<string> {
    const raw = await this.storage.readText(this.draftPath())
    if (!raw) return ""
    try {
      const parsed = JSON.parse(raw) as { text?: unknown }
      return typeof parsed.text === "string" ? parsed.text : ""
    } catch {
      return ""
    }
  }

  async recover(nowMs = Date.now()): Promise<PeonRecoveredSession> {
    const raw = (await this.storage.readText(this.logPath())) ?? ""
    const lines = raw.split("\n").filter((l) => l.length > 0)
    const validEntries: PeonJournalEntry[] = []
    let truncated = 0

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      try {
        const frame = JSON.parse(line) as Partial<PeonJournalFrame>
        if (
          frame.v !== 1 ||
          typeof frame.seq !== "number" ||
          typeof frame.ts !== "number" ||
          typeof frame.kind !== "string" ||
          typeof frame.turnId !== "string" ||
          typeof frame.crc !== "string" ||
          typeof frame.data !== "object" ||
          frame.data === null
        ) {
          truncated += lines.length - i
          break
        }
        const entry: PeonJournalEntry = {
          v: 1,
          seq: frame.seq,
          ts: frame.ts,
          kind: frame.kind as PeonJournalKind,
          turnId: frame.turnId,
          data: frame.data as Record<string, unknown>
        }
        const expected = crc32cHex(JSON.stringify(entry))
        if (expected !== frame.crc) {
          truncated += lines.length - i
          break
        }
        validEntries.push(entry)
      } catch {
        truncated += lines.length - i
        break
      }
    }

    // Re-serialize cleanly if torn tail was truncated.
    if (truncated > 0) {
      const cleanRaw = validEntries
        .map((e) => `${JSON.stringify({ ...e, crc: crc32cHex(JSON.stringify(e)) })}\n`)
        .join("")
      await this.storage.writeText(this.logPath(), cleanRaw)
    }

    this.entries = validEntries
    this.seq = validEntries.length > 0 ? validEntries[validEntries.length - 1]!.seq : 0

    // Identify open tool intents & open turns for crash-safe recovery.
    const openIntents = new Map<
      string,
      {
        readonly callId: string
        readonly toolName: string
        readonly turnId: string
        readonly idempotent: boolean
        readonly args: Record<string, unknown>
      }
    >()
    const openTurns = new Set<string>()
    const pinnedRules: string[] = []

    for (const e of validEntries) {
      if (e.kind === "turn_started") {
        openTurns.add(e.turnId)
      } else if (e.kind === "turn_committed" || e.kind === "turn_interrupted") {
        openTurns.delete(e.turnId)
      } else if (e.kind === "tool_intent") {
        const callId = String(e.data["callId"] ?? "")
        if (callId) {
          openIntents.set(callId, {
            callId,
            toolName: String(e.data["toolName"] ?? ""),
            turnId: e.turnId,
            idempotent: e.data["idempotent"] === true,
            args:
              typeof e.data["args"] === "object" && e.data["args"] !== null
                ? (e.data["args"] as Record<string, unknown>)
                : {}
          })
        }
      } else if (e.kind === "tool_result") {
        const callId = String(e.data["callId"] ?? "")
        openIntents.delete(callId)
      } else if (e.kind === "pinned_rule") {
        const rule = String(e.data["rule"] ?? "").trim()
        if (rule) pinnedRules.push(rule)
      }
    }

    const ambiguousNonIdempotentTools: Array<{
      readonly callId: string
      readonly toolName: string
      readonly turnId: string
    }> = []
    const replayableIdempotentTools: Array<{
      readonly callId: string
      readonly toolName: string
      readonly turnId: string
      readonly args: Record<string, unknown>
    }> = []

    for (const intent of openIntents.values()) {
      if (intent.idempotent) {
        replayableIdempotentTools.push({
          callId: intent.callId,
          toolName: intent.toolName,
          turnId: intent.turnId,
          args: intent.args
        })
      } else {
        ambiguousNonIdempotentTools.push({
          callId: intent.callId,
          toolName: intent.toolName,
          turnId: intent.turnId
        })
        await this.append(
          "tool_result",
          intent.turnId,
          {
            callId: intent.callId,
            toolName: intent.toolName,
            ok: false,
            interrupted: true,
            preview: "Peon stopped while this mutating tool was running; not auto-rerun."
          },
          nowMs
        )
      }
    }

    for (const turnId of openTurns) {
      await this.append(
        "turn_interrupted",
        turnId,
        { reason: "crash_or_reload" },
        nowMs
      )
    }

    const draft = await this.loadDraft()
    return {
      sessionId: this.sessionId,
      entries: [...this.entries],
      lastSeq: this.seq,
      truncatedCorruptTailLines: truncated,
      ambiguousNonIdempotentTools,
      replayableIdempotentTools,
      pinnedRules,
      draft
    }
  }
}
