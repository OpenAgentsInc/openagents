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

export const saveWorldLocal = async (snapshot: WorldSnapshot): Promise<void> => {
  const record: StoredLocalWorld = {
    worldId: snapshot.manifest.worldId,
    updatedAtMs: Date.now(),
    snapshot
  }
  const native = getNativeWorldStorageBridge()
  if (native) {
    await native.saveWorld(record)
    await native.setMeta("last_world_id", record.worldId)
  }
  await idbPut(STORE_WORLDS, record as unknown as Record<string, unknown>, snapshot.manifest.worldId)
  await idbPut(
    STORE_META,
    { key: "last_world_id", value: snapshot.manifest.worldId },
    "last_world_id"
  )
}

export const loadWorldLocal = async (worldId: string): Promise<WorldSnapshot | null> => {
  const native = getNativeWorldStorageBridge()
  if (native) {
    const found = await native.loadWorld(worldId)
    if (found) return found
  }
  const rec = await idbGet<StoredLocalWorld>(STORE_WORLDS, worldId)
  return rec?.snapshot ?? null
}

export const loadLastLocalWorld = async (): Promise<WorldSnapshot | null> => {
  const native = getNativeWorldStorageBridge()
  const nativeLastId = native ? await native.getMeta<string>("last_world_id") : null
  if (nativeLastId) {
    const found = await loadWorldLocal(nativeLastId)
    if (found) return found
  }
  const meta = await idbGet<{ key: string; value: string }>(STORE_META, "last_world_id")
  if (meta?.value) {
    const found = await loadWorldLocal(meta.value)
    if (found) return found
  }
  const all = await listLocalWorlds()
  return all[0]?.snapshot ?? null
}

export const listLocalWorlds = async (): Promise<ReadonlyArray<StoredLocalWorld>> => {
  const native = getNativeWorldStorageBridge()
  if (native) {
    return native.listWorlds()
  }
  const rows = await idbGetAll<StoredLocalWorld>(STORE_WORLDS)
  return [...rows].sort((a, b) => b.updatedAtMs - a.updatedAtMs)
}

export const downloadE3dWorldZip = (snapshot: WorldSnapshot): void => {
  const bytes = encodeE3dWorldZip(snapshot)
  const blob = new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: "application/zip" }
  )
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  const safeName =
    snapshot.manifest.name.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) ||
    snapshot.manifest.seed
  a.href = url
  a.download = `${safeName}.e3dworld.zip`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export const importE3dWorldZipFile = async (file: File): Promise<WorldSnapshot> => {
  const buf = new Uint8Array(await file.arrayBuffer())
  const snap = decodeE3dWorldZip(buf)
  await saveWorldLocal(snap)
  return snap
}
