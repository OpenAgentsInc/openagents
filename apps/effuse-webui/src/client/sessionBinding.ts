/**
 * OWUI-A1 Browser Client: Non-Extractable Web Crypto ECDSA P-256 + IndexedDB Session Binding
 *
 * Strictly browser-safe (`0` `node:*` imports):
 * - Generates an ECDSA P-256 keypair with `extractable: false` so private key material can
 *   never be exported by XSS or exfiltrated out of the browser profile.
 * - Persists the `CryptoKeyPair` inside IndexedDB (`effuse-webui-session-binding`).
 * - Signs server-issued HTTP `428 Precondition Required` HMAC challenges using `SHA-256`.
 */

const IDB_NAME = "effuse-webui-session-binding"
const IDB_STORE = "keys"
const IDB_KEY_ID = "device-ecdsa-p256"

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"))
  })
}

async function readStoredKeyPair(): Promise<CryptoKeyPair | null> {
  if (typeof indexedDB === "undefined") return null
  try {
    const db = await openKeyDb()
    return await new Promise<CryptoKeyPair | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly")
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY_ID)
      req.onsuccess = () => resolve((req.result as CryptoKeyPair | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return null
  }
}

async function writeStoredKeyPair(pair: CryptoKeyPair): Promise<void> {
  if (typeof indexedDB === "undefined") return
  try {
    const db = await openKeyDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite")
      tx.objectStore(IDB_STORE).put(pair, IDB_KEY_ID)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // Fallback to in-memory keypair if IndexedDB is blocked in private mode
  }
}

let inMemoryFallbackKeyPair: CryptoKeyPair | null = null

export async function getOrCreateDeviceKeyPair(): Promise<CryptoKeyPair> {
  if (inMemoryFallbackKeyPair) return inMemoryFallbackKeyPair
  const stored = await readStoredKeyPair()
  if (stored) {
    inMemoryFallbackKeyPair = stored
    return stored
  }
  const generated = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"]
  )
  inMemoryFallbackKeyPair = generated
  await writeStoredKeyPair(generated)
  return generated
}

export async function exportDevicePublicKeySpki(): Promise<string> {
  const pair = await getOrCreateDeviceKeyPair()
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey)
  return bytesToBase64Url(new Uint8Array(spki))
}

export async function signChallengeWithDeviceKey(challenge: string): Promise<string> {
  const pair = await getOrCreateDeviceKeyPair()
  const data = new TextEncoder().encode(challenge)
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: { name: "SHA-256" } },
    pair.privateKey,
    data
  )
  return bytesToBase64Url(new Uint8Array(sig))
}
