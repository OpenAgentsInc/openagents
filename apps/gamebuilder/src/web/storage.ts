/**
 * Local-first browser storage layer:
 * - IndexedDB offline world snapshots & sparse delta persistence (works in Airplane Mode)
 * - Persistent zero-account Ed25519 guest device keypair via WebCrypto
 * - Client-side `.e3dworld.zip` export & offline drag-and-drop import
 */

import { Data, Effect, Layer, ManagedRuntime } from "effect"
import { recordNonFatalError } from "../nonfatal.ts"
import {
  decodeE3dWorldZip,
  encodeE3dWorldZip,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { getNativeWorldStorageBridge } from "./backup-storage.ts"
import {
  exportWorldZipViaHost,
  getNativeHostStorage,
  type HostBridgeEnvironment
} from "./native-bridge.ts"

const DB_NAME = "openagents_gamebuilder_worlds_v1"
const STORE_WORLDS = "worlds"
const STORE_META = "meta"

export interface GuestDeviceIdentity {
  readonly actorId: string
  readonly pubKey: string
  readonly displayName: string
  readonly createdAtMs: number
}

class GameBuilderStorageError extends Data.TaggedError("GameBuilderStorageError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toStorageError = (err: unknown, fallback: string): GameBuilderStorageError =>
  new GameBuilderStorageError({
    message: err instanceof Error ? err.message : err ? String(err) : fallback,
    cause: err
  })

const openDbEffect = (): Effect.Effect<IDBDatabase, GameBuilderStorageError> =>
  Effect.callback<IDBDatabase, GameBuilderStorageError>((resume) => {
    if (typeof indexedDB === "undefined") {
      resume(Effect.fail(new GameBuilderStorageError({ message: "IndexedDB unavailable" })))
      return Effect.void
    }
    let settled = false
    let openedDb: IDBDatabase | null = null
    const req = indexedDB.open(DB_NAME, 1)
    const cleanup = (): void => {
      req.onupgradeneeded = null
      req.onsuccess = null
      req.onerror = null
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_WORLDS)) {
        db.createObjectStore(STORE_WORLDS, { keyPath: "worldId" })
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" })
      }
    }
    req.onsuccess = () => {
      if (settled) {
        req.result.close()
        return
      }
      settled = true
      openedDb = req.result
      cleanup()
      resume(Effect.succeed(req.result))
    }
    req.onerror = () => {
      if (settled) return
      settled = true
      const err = req.error
      cleanup()
      resume(Effect.fail(toStorageError(err, "IndexedDB open error")))
    }
    return Effect.sync(() => {
      settled = true
      cleanup()
      openedDb?.close()
    })
  })

const withIdbEffect = <A>(
  use: (db: IDBDatabase) => Effect.Effect<A, GameBuilderStorageError>
): Effect.Effect<A, GameBuilderStorageError> =>
  Effect.acquireUseRelease(openDbEffect(), use, (db) =>
    Effect.sync(() => {
      db.close()
    })
  )

const idbGetEffect = <T>(storeName: string, key: string): Effect.Effect<T | null> =>
  withIdbEffect((db) =>
    Effect.callback<T | null, GameBuilderStorageError>((resume) => {
      let settled = false
      const tx = db.transaction(storeName, "readonly")
      const req = tx.objectStore(storeName).get(key)
      const cleanup = (): void => {
        req.onsuccess = null
        req.onerror = null
      }
      req.onsuccess = () => {
        if (settled) return
        settled = true
        const val = (req.result as T | undefined) ?? null
        cleanup()
        resume(Effect.succeed(val))
      }
      req.onerror = () => {
        if (settled) return
        settled = true
        const err = req.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB get error")))
      }
      return Effect.sync(() => {
        settled = true
        cleanup()
        try {
          tx.abort()
        } catch (err) {
          recordNonFatalError("gamebuilder/storage", err, "idb-tx-abort")
        }
      })
    })
  ).pipe(
    Effect.catch((err) =>
      Effect.logDebug(`[gamebuilder] idbGet(${storeName}, ${key}) fallback: ${err.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (typeof localStorage === "undefined") return null
            const ls = localStorage.getItem(`gb:${storeName}:${key}`)
            return ls ? (JSON.parse(ls) as T) : null
          })
        )
      )
    )
  )

const idbPutEffect = (
  storeName: string,
  value: Record<string, unknown>,
  fallbackKey: string
): Effect.Effect<void> =>
  withIdbEffect((db) =>
    Effect.callback<void, GameBuilderStorageError>((resume) => {
      let settled = false
      const tx = db.transaction(storeName, "readwrite")
      const cleanup = (): void => {
        tx.oncomplete = null
        tx.onerror = null
        tx.onabort = null
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        cleanup()
        resume(Effect.void)
      }
      tx.onerror = () => {
        if (settled) return
        settled = true
        const err = tx.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB put error")))
      }
      tx.onabort = () => {
        if (settled) return
        settled = true
        const err = tx.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB transaction aborted")))
      }
      tx.objectStore(storeName).put(value)
      return Effect.sync(() => {
        settled = true
        cleanup()
        try {
          tx.abort()
        } catch (err) {
          recordNonFatalError("gamebuilder/storage", err, "idb-tx-abort")
        }
      })
    })
  ).pipe(
    Effect.catch((err) =>
      Effect.logDebug(`[gamebuilder] idbPut(${storeName}, ${fallbackKey}) fallback: ${err.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (typeof localStorage !== "undefined") {
              localStorage.setItem(`gb:${storeName}:${fallbackKey}`, JSON.stringify(value))
            }
          })
        )
      )
    )
  )

const idbGetAllEffect = <T>(storeName: string): Effect.Effect<ReadonlyArray<T>> =>
  withIdbEffect((db) =>
    Effect.callback<ReadonlyArray<T>, GameBuilderStorageError>((resume) => {
      let settled = false
      const tx = db.transaction(storeName, "readonly")
      const req = tx.objectStore(storeName).getAll()
      const cleanup = (): void => {
        req.onsuccess = null
        req.onerror = null
      }
      req.onsuccess = () => {
        if (settled) return
        settled = true
        const rows = (req.result as Array<T>) ?? []
        cleanup()
        resume(Effect.succeed(rows))
      }
      req.onerror = () => {
        if (settled) return
        settled = true
        const err = req.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB getAll error")))
      }
      return Effect.sync(() => {
        settled = true
        cleanup()
        try {
          tx.abort()
        } catch (err) {
          recordNonFatalError("gamebuilder/storage", err, "idb-tx-abort")
        }
      })
    })
  ).pipe(
    Effect.catch((err) =>
      Effect.logDebug(`[gamebuilder] idbGetAll(${storeName}) fallback: ${err.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (typeof localStorage === "undefined") return []
            const out: Array<T> = []
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i)
              if (k?.startsWith(`gb:${storeName}:`)) {
                const raw = localStorage.getItem(k)
                if (raw) out.push(JSON.parse(raw) as T)
              }
            }
            return out
          })
        )
      )
    )
  )

const idbDeleteEffect = (storeName: string, key: string): Effect.Effect<boolean> =>
  withIdbEffect((db) =>
    Effect.callback<boolean, GameBuilderStorageError>((resume) => {
      let settled = false
      const tx = db.transaction(storeName, "readwrite")
      const cleanup = (): void => {
        tx.oncomplete = null
        tx.onerror = null
        tx.onabort = null
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        cleanup()
        resume(Effect.succeed(true))
      }
      tx.onerror = () => {
        if (settled) return
        settled = true
        const err = tx.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB delete error")))
      }
      tx.onabort = () => {
        if (settled) return
        settled = true
        const err = tx.error
        cleanup()
        resume(Effect.fail(toStorageError(err, "IndexedDB transaction aborted")))
      }
      tx.objectStore(storeName).delete(key)
      return Effect.sync(() => {
        settled = true
        cleanup()
        try {
          tx.abort()
        } catch (err) {
          recordNonFatalError("gamebuilder/storage", err, "idb-tx-abort")
        }
      })
    })
  ).pipe(
    Effect.catch((err) =>
      Effect.logDebug(`[gamebuilder] idbDelete(${storeName}, ${key}) fallback: ${err.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (typeof localStorage !== "undefined") {
              localStorage.removeItem(`gb:${storeName}:${key}`)
              return true
            }
            return false
          })
        )
      )
    )
  )

const storageRuntime = ManagedRuntime.make(Layer.empty)

const idbGet = <T>(storeName: string, key: string): Promise<T | null> =>
  storageRuntime.runPromise(idbGetEffect<T>(storeName, key))

const idbPut = (
  storeName: string,
  value: Record<string, unknown>,
  fallbackKey: string
): Promise<void> => storageRuntime.runPromise(idbPutEffect(storeName, value, fallbackKey))

const idbGetAll = <T>(storeName: string): Promise<ReadonlyArray<T>> =>
  storageRuntime.runPromise(idbGetAllEffect<T>(storeName))

const toHex = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

export const getOrCreateGuestIdentity = async (
  preferredName?: string
): Promise<GuestDeviceIdentity> => {
  const native = getNativeWorldStorageBridge()
  const nativeExisting = native ? await native.getMeta<GuestDeviceIdentity>("guest_identity") : null
  const existing = nativeExisting
    ? { key: "guest_identity", value: nativeExisting }
    : await idbGet<{ key: string; value: GuestDeviceIdentity }>(STORE_META, "guest_identity")
  if (existing?.value) {
    if (preferredName && preferredName.trim() && preferredName.trim() !== existing.value.displayName) {
      const updated: GuestDeviceIdentity = {
        ...existing.value,
        displayName: preferredName.trim().slice(0, 28)
      }
      if (native) await native.setMeta("guest_identity", updated)
      await idbPut(STORE_META, { key: "guest_identity", value: updated }, "guest_identity")
      return updated
    }
    return existing.value
  }

  let pubHex = ""
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const kp = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair
      const rawPub = await crypto.subtle.exportKey("raw", kp.publicKey)
      pubHex = `ed25519:${toHex(rawPub)}`
    }
  } catch (err) {
    // Fallback on non-HTTPS LAN origins
    recordNonFatalError("gamebuilder/storage", err, "ed25519-keygen-fallback")
  }
  if (!pubHex) {
    const rand = new Uint8Array(32)
    crypto.getRandomValues(rand)
    pubHex = `ed25519-fallback:${toHex(rand)}`
  }

  const shortId = pubHex.split(":")[1]!.slice(0, 12)
  const identity: GuestDeviceIdentity = {
    actorId: `guest_${shortId}`,
    pubKey: pubHex,
    displayName: preferredName?.trim() || "Explorer",
    createdAtMs: Date.now()
  }
  if (native) await native.setMeta("guest_identity", identity)
  await idbPut(STORE_META, { key: "guest_identity", value: identity }, "guest_identity")
  return identity
}

export const updateGuestDisplayName = async (displayName: string): Promise<GuestDeviceIdentity> =>
  getOrCreateGuestIdentity(displayName)

export interface StoredLocalWorld {
  readonly worldId: string
  readonly updatedAtMs: number
  readonly snapshot: WorldSnapshot
}

export const saveWorldLocal = async (
  snapshot: WorldSnapshot,
  env?: HostBridgeEnvironment
): Promise<void> => {
  const record: StoredLocalWorld = {
    worldId: snapshot.manifest.worldId,
    updatedAtMs: Date.now(),
    snapshot
  }
  const nativeStorage = getNativeHostStorage(env)
  if (nativeStorage) {
    try {
      await nativeStorage.writeWorld(snapshot.manifest.worldId, JSON.stringify(record))
      if (nativeStorage.writeMeta) {
        await nativeStorage.writeMeta("last_world_id", snapshot.manifest.worldId)
      }
      return
    } catch (err) {
      // Fall back to backup bridge or IndexedDB/localStorage if native bridge write fails
      recordNonFatalError("gamebuilder/storage", err, "native-save-world-fallback")
    }
  }
  const native = getNativeWorldStorageBridge()
  if (native) {
    await native.saveWorld(record)
    await native.setMeta("last_world_id", record.worldId)
    return
  }
  await idbPut(STORE_WORLDS, record as unknown as Record<string, unknown>, snapshot.manifest.worldId)
  await idbPut(
    STORE_META,
    { key: "last_world_id", value: snapshot.manifest.worldId },
    "last_world_id"
  )
}

export const loadWorldLocal = async (
  worldId: string,
  env?: HostBridgeEnvironment
): Promise<WorldSnapshot | null> => {
  const nativeStorage = getNativeHostStorage(env)
  if (nativeStorage) {
    try {
      const raw = await nativeStorage.readWorld(worldId)
      if (raw) {
        const parsed = JSON.parse(raw) as StoredLocalWorld | WorldSnapshot
        return "snapshot" in parsed ? parsed.snapshot : parsed
      }
      return null
    } catch (err) {
      // Fall back to backup bridge or IndexedDB/localStorage
      recordNonFatalError("gamebuilder/storage", err, "native-load-world-fallback")
    }
  }
  const native = getNativeWorldStorageBridge()
  if (native) {
    const found = await native.loadWorld(worldId)
    if (found) return found
  }
  const rec = await idbGet<StoredLocalWorld>(STORE_WORLDS, worldId)
  return rec?.snapshot ?? null
}

export const loadLastLocalWorld = async (
  env?: HostBridgeEnvironment
): Promise<WorldSnapshot | null> => {
  const nativeStorage = getNativeHostStorage(env)
  if (nativeStorage) {
    try {
      const lastId = nativeStorage.readMeta ? await nativeStorage.readMeta("last_world_id") : null
      if (lastId) {
        const found = await loadWorldLocal(lastId, env)
        if (found) return found
      }
      const all = await listLocalWorlds(env)
      return all[0]?.snapshot ?? null
    } catch (err) {
      // Fall back to backup bridge or IndexedDB/localStorage
      recordNonFatalError("gamebuilder/storage", err, "native-load-last-world-fallback")
    }
  }
  const native = getNativeWorldStorageBridge()
  const nativeLastId = native ? await native.getMeta<string>("last_world_id") : null
  if (nativeLastId) {
    const found = await loadWorldLocal(nativeLastId, env)
    if (found) return found
  }
  const meta = await idbGet<{ key: string; value: string }>(STORE_META, "last_world_id")
  if (meta?.value) {
    const found = await loadWorldLocal(meta.value, env)
    if (found) return found
  }
  const all = await listLocalWorlds(env)
  return all[0]?.snapshot ?? null
}

export const listLocalWorlds = async (
  env?: HostBridgeEnvironment
): Promise<ReadonlyArray<StoredLocalWorld>> => {
  const nativeStorage = getNativeHostStorage(env)
  if (nativeStorage) {
    try {
      const ids = await nativeStorage.listWorldIds()
      const rows: Array<StoredLocalWorld> = []
      for (const id of ids) {
        const raw = await nativeStorage.readWorld(id)
        if (!raw) continue
        try {
          const parsed = JSON.parse(raw) as StoredLocalWorld | WorldSnapshot
          if ("snapshot" in parsed) {
            rows.push(parsed)
          } else {
            rows.push({
              worldId: parsed.manifest.worldId,
              updatedAtMs: Date.now(),
              snapshot: parsed
            })
          }
        } catch (err) {
          // Skip malformed stored snapshot entries
          recordNonFatalError("gamebuilder/storage", err, "native-list-world-parse")
        }
      }
      return rows.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    } catch (err) {
      // Fall back to backup bridge or IndexedDB/localStorage
      recordNonFatalError("gamebuilder/storage", err, "native-list-worlds-fallback")
    }
  }
  const native = getNativeWorldStorageBridge()
  if (native) {
    return native.listWorlds()
  }
  const rows = await idbGetAll<StoredLocalWorld>(STORE_WORLDS)
  return [...rows].sort((a, b) => b.updatedAtMs - a.updatedAtMs)
}

export const deleteWorldLocal = async (
  worldId: string,
  env?: HostBridgeEnvironment
): Promise<boolean> => {
  const nativeStorage = getNativeHostStorage(env)
  if (nativeStorage) {
    try {
      return await nativeStorage.deleteWorld(worldId)
    } catch (err) {
      recordNonFatalError("gamebuilder/storage", err, "native-delete-world")
      return false
    }
  }
  return storageRuntime.runPromise(idbDeleteEffect(STORE_WORLDS, worldId))
}

export const buildE3dWorldZipFilename = (snapshot: WorldSnapshot): string => {
  const safeName =
    snapshot.manifest.name.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) ||
    snapshot.manifest.seed
  return `${safeName}.e3dworld.zip`
}

export const downloadE3dWorldZip = (
  snapshot: WorldSnapshot,
  env?: HostBridgeEnvironment
): void => {
  const bytes = encodeE3dWorldZip(snapshot)
  const filename = buildE3dWorldZipFilename(snapshot)
  void exportWorldZipViaHost(filename, bytes, env)
}

export const importE3dWorldZipBytes = async (
  bytes: Uint8Array,
  env?: HostBridgeEnvironment
): Promise<WorldSnapshot> => {
  const snap = decodeE3dWorldZip(bytes)
  await saveWorldLocal(snap, env)
  return snap
}

export const importE3dWorldZipFile = async (
  file: File,
  env?: HostBridgeEnvironment
): Promise<WorldSnapshot> => {
  const buf = new Uint8Array(await file.arrayBuffer())
  return importE3dWorldZipBytes(buf, env)
}
