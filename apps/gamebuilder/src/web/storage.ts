/**
 * Local-first browser storage layer:
 * - IndexedDB offline world snapshots & sparse delta persistence (works in Airplane Mode)
 * - Persistent zero-account Ed25519 guest device keypair via WebCrypto
 * - Client-side `.e3dworld.zip` export & offline drag-and-drop import
 */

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

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_WORLDS)) {
        db.createObjectStore(STORE_WORLDS, { keyPath: "worldId" })
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open error"))
  })

const idbGet = async <T>(storeName: string, key: string): Promise<T | null> => {
  try {
    const db = await openDb()
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly")
      const req = tx.objectStore(storeName).get(key)
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
  } catch {
    if (typeof localStorage === "undefined") return null
    const ls = localStorage.getItem(`gb:${storeName}:${key}`)
    return ls ? (JSON.parse(ls) as T) : null
  }
}

const idbPut = async (storeName: string, value: Record<string, unknown>, fallbackKey: string): Promise<void> => {
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite")
      tx.objectStore(storeName).put(value)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(`gb:${storeName}:${fallbackKey}`, JSON.stringify(value))
    }
  }
}

const idbGetAll = async <T>(storeName: string): Promise<ReadonlyArray<T>> => {
  try {
    const db = await openDb()
    return await new Promise<ReadonlyArray<T>>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly")
      const req = tx.objectStore(storeName).getAll()
      req.onsuccess = () => resolve((req.result as Array<T>) ?? [])
      req.onerror = () => reject(req.error)
    })
  } catch {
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
  }
}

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
  } catch {
    // Fallback on non-HTTPS LAN origins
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
    } catch {
      // Fall back to backup bridge or IndexedDB/localStorage if native bridge write fails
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
    } catch {
      // Fall back to backup bridge or IndexedDB/localStorage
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
    } catch {
      // Fall back to backup bridge or IndexedDB/localStorage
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
        } catch {
          // Skip malformed stored snapshot entries
        }
      }
      return rows.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    } catch {
      // Fall back to backup bridge or IndexedDB/localStorage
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
    } catch {
      return false
    }
  }
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_WORLDS, "readwrite")
      tx.objectStore(STORE_WORLDS).delete(worldId)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return true
  } catch {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(`gb:${STORE_WORLDS}:${worldId}`)
      return true
    }
    return false
  }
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
