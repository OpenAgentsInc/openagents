/**
 * Client-side persistent storage, reinstall-safe native/filesystem world storage
 * bridge (`~/.openagents/worlds/`), offline cloud backup sync, and backup API client.
 */

import { Data, Effect, FileSystem, Layer, ManagedRuntime, Path, PlatformError } from "effect"
import { recordNonFatalError } from "../nonfatal.ts"
import { migrateWorldSnapshot, type WorldSnapshot } from "@openagentsinc/worlds"

export type BackupReason =
  | "auto"
  | "hourly"
  | "daily"
  | "pre_migration"
  | "pre_restore"
  | "manual"
  | "offline_sync"

export interface WorldBackupSummary {
  readonly backupId: string
  readonly worldRev: number
  readonly reason: BackupReason
  readonly createdAtMs: number
  readonly pieceCount: number
  readonly chestCount: number
  readonly sizeBytes: number
  readonly checksum: string
}

export interface StoragePersistenceStatus {
  readonly supported: boolean
  readonly persisted: boolean
  readonly quotaBytes?: number | undefined
  readonly usageBytes?: number | undefined
}

export interface StoredWorldEntry {
  readonly worldId: string
  readonly updatedAtMs: number
  readonly snapshot: WorldSnapshot
}

/**
 * Reinstall-safe storage bridge implemented by Electron / desktop / mobile shells
 * (storing worlds under `~/.openagents/worlds/` or platform Application Support
 * outside volatile browser cache).
 */
export interface NativeWorldStorageBridge {
  readonly kind: "filesystem" | "electron" | "ios" | "android" | "custom"
  readonly baseDir?: string | undefined
  readonly saveWorld: (entry: StoredWorldEntry) => Promise<void>
  readonly loadWorld: (worldId: string) => Promise<WorldSnapshot | null>
  readonly listWorlds: () => Promise<ReadonlyArray<StoredWorldEntry>>
  readonly deleteWorld?: ((worldId: string) => Promise<void>) | undefined
  readonly getMeta: <T>(key: string) => Promise<T | null>
  readonly setMeta: (key: string, value: unknown) => Promise<void>
}

declare global {
  // Optional preload hook injected by Electron / native WebView hosts.
  var __OPENAGENTS_WORLD_STORAGE__: NativeWorldStorageBridge | undefined
}

let activeNativeBridge: NativeWorldStorageBridge | null = null

export const setNativeWorldStorageBridge = (bridge: NativeWorldStorageBridge | null): void => {
  activeNativeBridge = bridge
}

export const getNativeWorldStorageBridge = (): NativeWorldStorageBridge | null => {
  if (activeNativeBridge) return activeNativeBridge
  if (typeof globalThis !== "undefined" && globalThis.__OPENAGENTS_WORLD_STORAGE__) {
    return globalThis.__OPENAGENTS_WORLD_STORAGE__
  }
  return null
}

/**
 * Queries current browser persistent-storage status without prompting.
 */
export const getStoragePersistenceStatus = async (): Promise<StoragePersistenceStatus> => {
  try {
    if (typeof navigator === "undefined" || !navigator.storage) {
      return { supported: false, persisted: false }
    }
    const persisted =
      typeof navigator.storage.persisted === "function"
        ? await navigator.storage.persisted()
        : false
    const est =
      typeof navigator.storage.estimate === "function"
        ? await navigator.storage.estimate().catch((err) => {
            recordNonFatalError("gamebuilder/backup-storage", err, "storage-estimate")
            return undefined
          })
        : undefined
    return {
      supported: true,
      persisted,
      ...(est?.quota !== undefined ? { quotaBytes: est.quota } : {}),
      ...(est?.usage !== undefined ? { usageBytes: est.usage } : {})
    }
  } catch {
    return { supported: false, persisted: false }
  }
}

/**
 * Requests durable browser storage via `navigator.storage.persist()` on startup
 * so IndexedDB worlds resist automatic browser eviction.
 */
export const requestPersistentStorage = async (): Promise<StoragePersistenceStatus> => {
  try {
    if (typeof navigator === "undefined" || !navigator.storage) {
      return { supported: false, persisted: false }
    }
    let persisted =
      typeof navigator.storage.persisted === "function"
        ? await navigator.storage.persisted()
        : false
    if (!persisted && typeof navigator.storage.persist === "function") {
      persisted = await navigator.storage.persist()
    }
    const est =
      typeof navigator.storage.estimate === "function"
        ? await navigator.storage.estimate().catch((err) => {
            recordNonFatalError("gamebuilder/backup-storage", err, "storage-estimate")
            return undefined
          })
        : undefined
    return {
      supported: true,
      persisted,
      ...(est?.quota !== undefined ? { quotaBytes: est.quota } : {}),
      ...(est?.usage !== undefined ? { usageBytes: est.usage } : {})
    }
  } catch {
    return { supported: false, persisted: false }
  }
}

const sanitizeFileKey = (raw: string): string => {
  const safe = raw.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "_")
  return safe || "item"
}

class BackupStorageParseError extends Data.TaggedError("BackupStorageParseError")<{
  readonly cause: unknown
}> {}

const toFsSystemError = (
  method: string,
  pathOrDescriptor: string,
  cause: unknown
): PlatformError.PlatformError => {
  const code = (cause as { readonly code?: string } | null)?.code
  const tag: PlatformError.SystemErrorTag =
    code === "ENOENT"
      ? "NotFound"
      : code === "EACCES" || code === "EPERM"
        ? "PermissionDenied"
        : code === "EEXIST"
          ? "AlreadyExists"
          : "Unknown"
  return PlatformError.systemError({
    _tag: tag,
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })
}

/**
 * Pure Effect `FileSystem` + `Path`-backed `NativeWorldStorageBridge` using atomic
 * temp-file + rename writes so abrupt app exits or reinstalls never corrupt saved worlds.
 */
export const createFilesystemWorldStorage = (
  persistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path>,
  baseDir: string
): NativeWorldStorageBridge => {
  const runtime = ManagedRuntime.make(persistenceLayer)

  const ensureDirsEffect = Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const worldsDir = pathSvc.join(baseDir, "worlds")
    const metaDir = pathSvc.join(baseDir, "meta")
    yield* fs.makeDirectory(worldsDir, { recursive: true })
    yield* fs.makeDirectory(metaDir, { recursive: true })
    return { worldsDir, metaDir }
  })

  const writeAtomicJsonEffect = (targetPath: string, value: unknown) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const tmpPath = `${targetPath}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
      yield* fs.writeFileString(tmpPath, JSON.stringify(value, null, 2))
      yield* fs.rename(tmpPath, targetPath)
    })

  return {
    kind: "filesystem",
    baseDir,
    saveWorld: (entry) =>
      runtime.runPromise(
        Effect.gen(function*() {
          const pathSvc = yield* Path.Path
          const { worldsDir } = yield* ensureDirsEffect
          const file = pathSvc.join(worldsDir, `${sanitizeFileKey(entry.worldId)}.json`)
          yield* writeAtomicJsonEffect(file, entry)
        })
      ),
    loadWorld: (worldId) =>
      runtime.runPromise(
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const file = pathSvc.join(baseDir, "worlds", `${sanitizeFileKey(worldId)}.json`)
          if (!(yield* fs.exists(file))) return null
          const raw = yield* fs.readFileString(file)
          const parsed = JSON.parse(raw) as Partial<StoredWorldEntry>
          if (!parsed.snapshot) return null
          return migrateWorldSnapshot(parsed.snapshot).snapshot
        })
      ),
    listWorlds: () =>
      runtime.runPromise(
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const worldsDir = pathSvc.join(baseDir, "worlds")
          if (!(yield* fs.exists(worldsDir))) return []
          const files = yield* fs.readDirectory(worldsDir)
          const out: Array<StoredWorldEntry> = []
          for (const name of files) {
            if (!name.endsWith(".json")) continue
            const entry = yield* fs.readFileString(pathSvc.join(worldsDir, name)).pipe(
              Effect.flatMap((raw) =>
                Effect.try({
                  try: () => {
                    const parsed = JSON.parse(raw) as Partial<StoredWorldEntry>
                    if (!parsed.snapshot) return null
                    const migrated = migrateWorldSnapshot(parsed.snapshot).snapshot
                    return {
                      worldId: parsed.worldId ?? migrated.manifest.worldId,
                      updatedAtMs:
                        typeof parsed.updatedAtMs === "number"
                          ? parsed.updatedAtMs
                          : migrated.manifest.updatedAtMs,
                      snapshot: migrated
                    } satisfies StoredWorldEntry
                  },
                  catch: (cause) => new BackupStorageParseError({ cause })
                })
              ),
              Effect.catch((err) => {
                // Skip unreadable temp/corrupt entries without losing healthy worlds
                recordNonFatalError("gamebuilder/backup-storage", err, `list-world:${name}`)
                return Effect.succeed(null)
              })
            )
            if (entry) out.push(entry)
          }
          return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        })
      ),
    deleteWorld: (worldId) =>
      runtime.runPromise(
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const file = pathSvc.join(baseDir, "worlds", `${sanitizeFileKey(worldId)}.json`)
          if (yield* fs.exists(file)) {
            yield* fs.remove(file, { force: true })
          }
        })
      ),
    getMeta: <T>(key: string): Promise<T | null> =>
      runtime.runPromise(
        Effect.gen(function*() {
          const fs = yield* FileSystem.FileSystem
          const pathSvc = yield* Path.Path
          const file = pathSvc.join(baseDir, "meta", `${sanitizeFileKey(key)}.json`)
          if (!(yield* fs.exists(file))) return null
          return yield* fs.readFileString(file).pipe(
            Effect.flatMap((raw) =>
              Effect.try({
                try: () => (JSON.parse(raw) as { value?: T }).value ?? null,
                catch: (cause) => new BackupStorageParseError({ cause })
              })
            ),
            Effect.catch((err) => {
              recordNonFatalError("gamebuilder/backup-storage", err, `get-meta:${key}`)
              return Effect.succeed(null)
            })
          )
        })
      ),
    setMeta: (key: string, value: unknown): Promise<void> =>
      runtime.runPromise(
        Effect.gen(function*() {
          const pathSvc = yield* Path.Path
          const { metaDir } = yield* ensureDirsEffect
          const file = pathSvc.join(metaDir, `${sanitizeFileKey(key)}.json`)
          yield* writeAtomicJsonEffect(file, { key, value, updatedAtMs: Date.now() })
        })
      )
  }
}

const loadNodeBuiltin = async <T>(builtinName: string): Promise<T> => {
  const specifier = `node:${builtinName}`
  return (await import(/* @vite-ignore */ specifier)) as T
}

/**
 * Creates a reinstall-safe Node/Electron filesystem world store rooted at
 * `~/.openagents/worlds/` (or `overrideDir` if specified) backed by Effect
 * `FileSystem` & `Path`.
 */
export const createNodeFilesystemWorldStorage = async (
  overrideDir?: string
): Promise<NativeWorldStorageBridge> => {
  const [fsp, osMod, pathMod] = await Promise.all([
    loadNodeBuiltin<typeof import("node:fs/promises")>("fs/promises"),
    loadNodeBuiltin<typeof import("node:os")>("os"),
    loadNodeBuiltin<typeof import("node:path")>("path")
  ])
  const baseDir = overrideDir ?? pathMod.join(osMod.homedir(), ".openagents", "worlds")
  const nodeFs: FileSystem.FileSystem = FileSystem.makeNoop({
    exists: (p) =>
      Effect.promise(() =>
        fsp
          .access(p)
          .then(() => true)
          .catch(() => false)
      ),
    readFileString: (p, encoding) =>
      Effect.tryPromise({
        try: () => fsp.readFile(p, { encoding: (encoding as BufferEncoding | undefined) ?? "utf8" }),
        catch: (cause) => toFsSystemError("readFileString", p, cause)
      }),
    writeFileString: (p, data) =>
      Effect.tryPromise({
        try: () => fsp.writeFile(p, data, "utf8"),
        catch: (cause) => toFsSystemError("writeFileString", p, cause)
      }),
    makeDirectory: (p, options) =>
      Effect.tryPromise({
        try: async () => {
          await fsp.mkdir(p, {
            recursive: options?.recursive ?? false,
            ...(options?.mode !== undefined ? { mode: options.mode } : {})
          })
        },
        catch: (cause) => toFsSystemError("makeDirectory", p, cause)
      }),
    readDirectory: (p) =>
      Effect.tryPromise({
        try: () => fsp.readdir(p),
        catch: (cause) => toFsSystemError("readDirectory", p, cause)
      }),
    remove: (p, options) =>
      Effect.tryPromise({
        try: () =>
          fsp.rm(p, {
            recursive: options?.recursive ?? false,
            force: options?.force ?? false
          }),
        catch: (cause) => toFsSystemError("remove", p, cause)
      }),
    rename: (oldPath, newPath) =>
      Effect.tryPromise({
        try: () => fsp.rename(oldPath, newPath),
        catch: (cause) => toFsSystemError("rename", oldPath, cause)
      })
  })
  const persistenceLayer = Layer.mergeAll(
    Layer.succeed(FileSystem.FileSystem, nodeFs),
    Path.layer
  )
  await fsp.mkdir(pathMod.join(baseDir, "worlds"), { recursive: true })
  await fsp.mkdir(pathMod.join(baseDir, "meta"), { recursive: true })
  return createFilesystemWorldStorage(persistenceLayer, baseDir)
}

export interface BackupApiOptions {
  readonly apiBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly isOnline?: boolean | undefined
}

export interface OfflineBackupSyncResult {
  readonly ok: boolean
  readonly worldId?: string | undefined
  readonly backup?: WorldBackupSummary | undefined
  readonly reason?: string | undefined
}

const resolveBaseUrl = (apiBaseUrl?: string): string => (apiBaseUrl ?? "").replace(/\/+$/, "")

/**
 * Optional background cloud backup sync for offline-created worlds whenever
 * connectivity is available. Never throws so offline play remains uninterrupted.
 */
export const syncOfflineWorldBackup = async (
  snapshot: WorldSnapshot,
  opts: BackupApiOptions & {
    readonly actorId?: string | undefined
    readonly actorName?: string | undefined
  } = {}
): Promise<OfflineBackupSyncResult> => {
  const online = opts.isOnline ?? (typeof navigator === "undefined" || navigator.onLine !== false)
  if (!online) {
    return { ok: false, reason: "offline" }
  }
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") {
    return { ok: false, reason: "fetch_unavailable" }
  }
  const worldId = snapshot.manifest.worldId
  const url = `${resolveBaseUrl(opts.apiBaseUrl)}/api/worlds/${encodeURIComponent(worldId)}/backups`
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reason: "offline_sync",
        actorId: opts.actorId ?? snapshot.manifest.ownerActorId,
        actorName: opts.actorName ?? snapshot.manifest.ownerName,
        snapshot
      }),
      signal: AbortSignal.timeout(8000)
    })
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      backup?: WorldBackupSummary
      error?: string
    }
    if (!res.ok || !body.backup) {
      return { ok: false, reason: body.error ?? `HTTP ${res.status}` }
    }
    return { ok: true, worldId, backup: body.backup }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "network_error" }
  }
}

export const fetchWorldBackups = async (
  worldId: string,
  opts: BackupApiOptions = {}
): Promise<ReadonlyArray<WorldBackupSummary>> => {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") return []
  try {
    const url = `${resolveBaseUrl(opts.apiBaseUrl)}/api/worlds/${encodeURIComponent(worldId)}/backups`
    const res = await fetchFn(url, { signal: AbortSignal.timeout(6000) })
    if (!res.ok) return []
    const data = (await res.json()) as { backups?: ReadonlyArray<WorldBackupSummary> }
    return data.backups ?? []
  } catch {
    return []
  }
}

export const triggerManualBackup = async (
  worldId: string,
  actorId: string,
  actorName: string,
  opts: BackupApiOptions = {}
): Promise<{ readonly ok: boolean; readonly backup?: WorldBackupSummary | undefined; readonly error?: string | undefined }> => {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") return { ok: false, error: "Network unavailable" }
  try {
    const url = `${resolveBaseUrl(opts.apiBaseUrl)}/api/worlds/${encodeURIComponent(worldId)}/backups`
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "manual", actorId, actorName }),
      signal: AbortSignal.timeout(8000)
    })
    const data = (await res.json().catch(() => ({}))) as {
      backup?: WorldBackupSummary
      error?: string
    }
    if (!res.ok || !data.backup) return { ok: false, error: data.error ?? `HTTP ${res.status}` }
    return { ok: true, backup: data.backup }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" }
  }
}

export interface RestoreBackupResponse {
  readonly ok: boolean
  readonly cloned?: boolean | undefined
  readonly worldId?: string | undefined
  readonly inviteCode?: string | undefined
  readonly inviteUrl?: string | undefined
  readonly safetyBackup?: WorldBackupSummary | undefined
  readonly restoredBackup?: WorldBackupSummary | undefined
  readonly snapshot?: WorldSnapshot | undefined
  readonly error?: string | undefined
}

export const restoreWorldBackup = async (
  worldId: string,
  params: {
    readonly backupId: string
    readonly actorId: string
    readonly actorName: string
    readonly cloneAsNewWorld?: boolean | undefined
    readonly cloneName?: string | undefined
  },
  opts: BackupApiOptions = {}
): Promise<RestoreBackupResponse> => {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") return { ok: false, error: "Network unavailable" }
  try {
    const url = `${resolveBaseUrl(opts.apiBaseUrl)}/api/worlds/${encodeURIComponent(worldId)}/restore`
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10_000)
    })
    const data = (await res.json().catch(() => ({}))) as RestoreBackupResponse
    if (!res.ok) return { ok: false, error: data.error ?? `HTTP ${res.status}` }
    return { ...data, ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" }
  }
}

export const saveOrSyncWorldBackup = async (params: {
  readonly mode: string
  readonly snapshot: WorldSnapshot
  readonly actorId: string
  readonly actorName: string
}): Promise<{ readonly ok: boolean; readonly message: string }> => {
  const res =
    params.mode === "online"
      ? await triggerManualBackup(params.snapshot.manifest.worldId, params.actorId, params.actorName)
      : await syncOfflineWorldBackup(params.snapshot, {
          actorId: params.actorId,
          actorName: params.actorName
        })
  if (res.ok) return { ok: true, message: "Backup saved" }
  const detail = "error" in res ? res.error : "reason" in res ? res.reason : undefined
  return { ok: false, message: detail ?? "Backup failed" }
}

