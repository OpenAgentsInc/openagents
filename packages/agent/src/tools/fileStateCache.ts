/**
 * Bounded, path-normalized LRU cache of file read/write states for workspace tools.
 *
 * Enforces read-before-edit, external modification staleness detection (`mtimeMs` + `size` +
 * SHA-256 `contentHash`), unchanged-file re-read deduplication, and isolated `.clone()`
 * snapshots for forked subagents.
 */
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const DEFAULT_FILE_STATE_MAX_ENTRIES = 100
export const DEFAULT_FILE_STATE_MAX_BYTES = 25 * 1024 * 1024 // 25 MiB
export const MAX_FILE_STATE_TEXT_SNAPSHOT_BYTES = 512 * 1024

export type FileStateLastOp = "read" | "write" | "edit"

export interface FileStateEntry {
  readonly path: string
  readonly dev?: number | undefined
  readonly ino?: number | undefined
  readonly mtimeMs: number
  readonly size: number
  readonly offset: number | undefined
  readonly limit: number | undefined
  readonly isPartialView: boolean
  readonly contentHash: string
  readonly byteLength: number
  readonly readAtMs: number
  readonly lastOp?: FileStateLastOp | undefined
  readonly lineCount?: number | undefined
}

export interface FileStateCacheOptions {
  readonly maxEntries?: number | undefined
  readonly maxBytes?: number | undefined
}

export interface RecordReadInput {
  readonly path: string
  readonly dev?: number | undefined
  readonly ino?: number | undefined
  readonly mtimeMs: number
  readonly size: number
  readonly offset: number | undefined
  readonly limit: number | undefined
  readonly isPartialView: boolean
  readonly contentHash: string
  readonly byteLength: number
  readonly readAtMs?: number | undefined
  readonly lineCount?: number | undefined
}

export interface RecordWriteInput {
  readonly path: string
  readonly dev?: number | undefined
  readonly ino?: number | undefined
  readonly mtimeMs: number
  readonly size: number
  readonly contentHash: string
  readonly byteLength: number
  readonly readAtMs?: number | undefined
  readonly lastOp?: "write" | "edit" | undefined
  readonly lineCount?: number | undefined
}

export type FileStateFreshnessResult =
  | { readonly status: "unread" }
  | { readonly status: "fresh"; readonly entry: FileStateEntry }
  | { readonly status: "stale"; readonly entry: FileStateEntry; readonly reason: string }

/**
 * Normalize a filesystem path via `fs.realpathSync`, falling back to canonicalizing the
 * deepest existing ancestor (handling symlinked roots such as `/var` -> `/private/var` on
 * macOS for not-yet-created files) and finally `path.resolve`.
 */
export function normalizeFileStatePath(filePath: string): string {
  const resolved = path.resolve(filePath)
  try {
    return fs.realpathSync(resolved)
  } catch (err) {
    void err
    // Path does not exist yet (or cannot be realpath'd directly): resolve deepest existing ancestor.
    const trailingSegments: Array<string> = []
    let cursor = resolved
    while (true) {
      const parent = path.dirname(cursor)
      if (parent === cursor) {
        return resolved
      }
      trailingSegments.unshift(path.basename(cursor))
      cursor = parent
      try {
        const ancestorReal = fs.realpathSync(cursor)
        return path.join(ancestorReal, ...trailingSegments)
      } catch (ancErr) {
        void ancErr
      }
    }
  }
}

export function computeFileContentHash(content: Buffer | string): string {
  const hasher = createHash("sha256")
  if (Buffer.isBuffer(content)) {
    hasher.update(content)
  } else {
    hasher.update(content, "utf8")
  }
  return hasher.digest("hex")
}

export class FileStateCache {
  readonly maxEntries: number
  readonly maxBytes: number
  private readonly entries = new Map<string, FileStateEntry>()
  private readonly textSnapshots = new Map<string, string>()
  private readonly virtualReads = new Map<string, number>()
  private _totalBytes = 0

  constructor(options: FileStateCacheOptions = {}) {
    this.maxEntries =
      options.maxEntries !== undefined && Number.isFinite(options.maxEntries) && options.maxEntries >= 1
        ? Math.floor(options.maxEntries)
        : DEFAULT_FILE_STATE_MAX_ENTRIES
    this.maxBytes =
      options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes >= 1
        ? Math.floor(options.maxBytes)
        : DEFAULT_FILE_STATE_MAX_BYTES
  }

  get size(): number {
    return this.entries.size
  }

  get totalBytes(): number {
    return this._totalBytes
  }

  /**
   * Look up an entry WITHOUT changing its LRU recency order.
   */
  peek(filePath: string): FileStateEntry | undefined {
    const key = normalizeFileStatePath(filePath)
    return this.entries.get(key)
  }

  /**
   * Look up an entry and refresh its LRU recency position (MRU).
   */
  get(filePath: string): FileStateEntry | undefined {
    const key = normalizeFileStatePath(filePath)
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry
  }

  has(filePath: string): boolean {
    const key = normalizeFileStatePath(filePath)
    return this.entries.has(key)
  }

  /**
   * Record a virtual/remote read stamp for files read via an isolated guest VM (`vsock`),
   * remote cloud sandbox, or plugin interceptor where the host filesystem does not hold
   * the authoritative file bytes.
   */
  recordVirtualRead(filePath: string, readAtMs = Date.now()): void {
    const key = normalizeFileStatePath(filePath)
    this.virtualReads.delete(key)
    this.virtualReads.set(key, readAtMs)
    while (this.virtualReads.size > this.maxEntries) {
      const oldest = this.virtualReads.keys().next().value
      if (oldest === undefined) break
      this.virtualReads.delete(oldest)
    }
  }

  hasVirtualRead(filePath: string): boolean {
    return this.virtualReads.has(normalizeFileStatePath(filePath))
  }

  /**
   * Refresh LRU recency for an existing entry, optionally updating `readAtMs`.
   */
  touch(filePath: string, readAtMs?: number): boolean {
    const key = normalizeFileStatePath(filePath)
    const existing = this.entries.get(key)
    if (!existing) return false
    const updated: FileStateEntry =
      readAtMs !== undefined ? { ...existing, readAtMs } : existing
    this.entries.delete(key)
    this.entries.set(key, updated)
    return true
  }

  set(entry: FileStateEntry): FileStateEntry {
    const key = normalizeFileStatePath(entry.path)
    const byteLength = Math.max(0, Math.floor(entry.byteLength))
    const normalized: FileStateEntry = {
      ...entry,
      path: key,
      byteLength
    }
    const previous = this.entries.get(key)
    if (previous) {
      this._totalBytes = Math.max(0, this._totalBytes - previous.byteLength)
      this.entries.delete(key)
    }
    this.entries.set(key, normalized)
    this._totalBytes += byteLength
    this.evictIfNeeded()
    return normalized
  }

  recordRead(input: RecordReadInput): FileStateEntry {
    return this.set({
      path: input.path,
      ...(input.dev !== undefined && input.dev > 0 ? { dev: input.dev } : {}),
      ...(input.ino !== undefined && input.ino > 0 ? { ino: input.ino } : {}),
      mtimeMs: input.mtimeMs,
      size: input.size,
      offset: input.offset,
      limit: input.limit,
      isPartialView: input.isPartialView,
      contentHash: input.contentHash,
      byteLength: input.byteLength,
      readAtMs: input.readAtMs ?? Date.now(),
      lastOp: "read",
      ...(input.lineCount !== undefined ? { lineCount: input.lineCount } : {})
    })
  }

  recordWrite(input: RecordWriteInput): FileStateEntry {
    return this.set({
      path: input.path,
      ...(input.dev !== undefined && input.dev > 0 ? { dev: input.dev } : {}),
      ...(input.ino !== undefined && input.ino > 0 ? { ino: input.ino } : {}),
      mtimeMs: input.mtimeMs,
      size: input.size,
      offset: undefined,
      limit: undefined,
      isPartialView: false,
      contentHash: input.contentHash,
      byteLength: input.byteLength,
      readAtMs: input.readAtMs ?? Date.now(),
      lastOp: input.lastOp ?? "write",
      ...(input.lineCount !== undefined ? { lineCount: input.lineCount } : {})
    })
  }

  recordTextSnapshot(filePath: string, content: Buffer | string): void {
    const key = normalizeFileStatePath(filePath)
    if (Buffer.isBuffer(content)) {
      if (content.byteLength > MAX_FILE_STATE_TEXT_SNAPSHOT_BYTES) return
      const probeLen = Math.min(content.byteLength, 4096)
      for (let i = 0; i < probeLen; i += 1) {
        if (content[i] === 0) return
      }
      const decoded = content.toString("utf8")
      const clean = decoded.charCodeAt(0) === 0xfeff ? decoded.slice(1) : decoded
      this.textSnapshots.delete(key)
      this.textSnapshots.set(key, clean)
    } else {
      if (Buffer.byteLength(content, "utf8") > MAX_FILE_STATE_TEXT_SNAPSHOT_BYTES) return
      const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
      this.textSnapshots.delete(key)
      this.textSnapshots.set(key, clean)
    }
    while (this.textSnapshots.size > this.maxEntries) {
      const oldest = this.textSnapshots.keys().next().value
      if (oldest === undefined) break
      this.textSnapshots.delete(oldest)
    }
  }

  getTextSnapshot(filePath: string): string | undefined {
    return this.textSnapshots.get(normalizeFileStatePath(filePath))
  }

  /**
   * Check whether a target file has been read in this session and still matches its
   * cached `(dev, ino, mtimeMs, size)` and SHA-256 `contentHash` on disk.
   */
  checkFreshness(
    filePath: string,
    diskStat?: fs.Stats,
    diskBuffer?: Buffer
  ): FileStateFreshnessResult {
    const key = normalizeFileStatePath(filePath)
    const cached = this.entries.get(key)
    if (!cached) {
      return { status: "unread" }
    }
    const stat = diskStat ?? fs.statSync(key)
    if (stat.size !== cached.size) {
      return {
        status: "stale",
        entry: cached,
        reason: `size changed (${cached.size} -> ${stat.size} bytes)`
      }
    }
    if (cached.dev !== undefined && cached.dev > 0 && stat.dev > 0 && stat.dev !== cached.dev) {
      return {
        status: "stale",
        entry: cached,
        reason: `device changed (${cached.dev} -> ${stat.dev})`
      }
    }
    if (cached.ino !== undefined && cached.ino > 0 && stat.ino > 0 && stat.ino !== cached.ino) {
      return {
        status: "stale",
        entry: cached,
        reason: `inode changed (${cached.ino} -> ${stat.ino})`
      }
    }
    if (stat.mtimeMs !== cached.mtimeMs) {
      return {
        status: "stale",
        entry: cached,
        reason: "mtime changed"
      }
    }
    const buf = diskBuffer ?? fs.readFileSync(key)
    const currentHash = computeFileContentHash(buf)
    if (currentHash !== cached.contentHash) {
      return {
        status: "stale",
        entry: cached,
        reason: "content hash changed"
      }
    }
    return { status: "fresh", entry: cached }
  }

  /**
   * Return `true` when `filePath` exists in the cache from a prior `read` with identical
   * `(offset, limit)` and unmodified disk `(dev, ino, mtimeMs, size)` and `contentHash`.
   */
  isUnchangedRead(
    filePath: string,
    offset: number,
    limit: number,
    diskStat: fs.Stats,
    contentHash: string
  ): boolean {
    const cached = this.peek(filePath)
    if (!cached) return false
    if (cached.lastOp !== "read") return false
    if (cached.offset !== offset || cached.limit !== limit) return false
    if (cached.size !== diskStat.size) return false
    if (cached.dev !== undefined && cached.dev > 0 && diskStat.dev > 0 && cached.dev !== diskStat.dev) {
      return false
    }
    if (cached.ino !== undefined && cached.ino > 0 && diskStat.ino > 0 && cached.ino !== diskStat.ino) {
      return false
    }
    if (cached.mtimeMs !== diskStat.mtimeMs) return false
    return cached.contentHash === contentHash
  }

  /**
   * Check whether a previously read file has been modified externally on disk (or deleted),
   * useful for bypassing intra-turn read deduplication when disk state drifted.
   */
  isStaleOnDisk(filePath: string): boolean {
    const key = normalizeFileStatePath(filePath)
    const cached = this.entries.get(key)
    if (!cached) return true
    try {
      const stat = fs.statSync(key)
      if (stat.size !== cached.size || stat.mtimeMs !== cached.mtimeMs) {
        return true
      }
      if (cached.dev !== undefined && cached.dev > 0 && stat.dev > 0 && stat.dev !== cached.dev) {
        return true
      }
      if (cached.ino !== undefined && cached.ino > 0 && stat.ino > 0 && stat.ino !== cached.ino) {
        return true
      }
      const currentHash = computeFileContentHash(fs.readFileSync(key))
      return currentHash !== cached.contentHash
    } catch {
      return true
    }
  }

  /**
   * After a `/rewind` restores a file on disk, refresh its cached `mtimeMs`/`size`/`contentHash`
   * if an entry already existed in this cache (preserving its `offset`/`limit`/`lastOp` when
   * content matches), or delete it if the file no longer exists on disk.
   */
  syncRestoredFile(filePath: string): void {
    const key = normalizeFileStatePath(filePath)
    if (!fs.existsSync(key)) {
      this.delete(key)
      return
    }
    const existing = this.entries.get(key)
    if (!existing) return
    try {
      const stat = fs.statSync(key)
      const buf = fs.readFileSync(key)
      const hash = computeFileContentHash(buf)
      const contentMatches = hash === existing.contentHash
      this.set({
        ...existing,
        path: key,
        ...(stat.dev > 0 ? { dev: stat.dev } : { dev: undefined }),
        ...(stat.ino > 0 ? { ino: stat.ino } : { ino: undefined }),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        contentHash: hash,
        byteLength: buf.byteLength,
        readAtMs: Date.now(),
        ...(contentMatches ? {} : { offset: undefined, limit: undefined, isPartialView: false, lastOp: "write" })
      })
      this.recordTextSnapshot(key, buf)
    } catch {
      this.delete(key)
    }
  }

  delete(filePath: string): boolean {
    const key = normalizeFileStatePath(filePath)
    this.textSnapshots.delete(key)
    const hadVirtual = this.virtualReads.delete(key)
    const existing = this.entries.get(key)
    if (!existing) return hadVirtual
    this._totalBytes = Math.max(0, this._totalBytes - existing.byteLength)
    this.entries.delete(key)
    return true
  }

  clear(): void {
    this.entries.clear()
    this.textSnapshots.clear()
    this.virtualReads.clear()
    this._totalBytes = 0
  }

  /**
   * Create an isolated shallow clone preserving exact LRU ordering and limits
   * for forked subagents and pre-turn rollback snapshots.
   */
  clone(): FileStateCache {
    const copy = new FileStateCache({
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes
    })
    for (const [key, entry] of this.entries) {
      copy.entries.set(key, { ...entry })
      copy._totalBytes += entry.byteLength
    }
    for (const [key, snap] of this.textSnapshots) {
      copy.textSnapshots.set(key, snap)
    }
    for (const [key, readAt] of this.virtualReads) {
      copy.virtualReads.set(key, readAt)
    }
    return copy
  }

  /**
   * Replace this cache's entire contents from another snapshot (used during `/rewind`).
   */
  restoreFrom(snapshot: FileStateCache): void {
    this.entries.clear()
    this.textSnapshots.clear()
    this.virtualReads.clear()
    this._totalBytes = 0
    for (const [key, entry] of snapshot.entries) {
      this.entries.set(key, { ...entry })
      this._totalBytes += entry.byteLength
    }
    for (const [key, snap] of snapshot.textSnapshots) {
      this.textSnapshots.set(key, snap)
    }
    for (const [key, readAt] of snapshot.virtualReads) {
      this.virtualReads.set(key, readAt)
    }
    this.evictIfNeeded()
  }

  keys(): ReadonlyArray<string> {
    return [...this.entries.keys()]
  }

  values(): ReadonlyArray<FileStateEntry> {
    return [...this.entries.values()]
  }

  private evictIfNeeded(): void {
    while (
      this.entries.size > this.maxEntries ||
      (this._totalBytes > this.maxBytes && this.entries.size > 1)
    ) {
      const oldestKey = this.entries.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      this.textSnapshots.delete(oldestKey)
      if (oldest) {
        this._totalBytes = Math.max(0, this._totalBytes - oldest.byteLength)
      }
    }
  }
}
