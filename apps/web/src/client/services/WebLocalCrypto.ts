/**
 * Layer 1 Web & Mobile WebView Local At-Rest Crypto (`oa_web1:`).
 *
 * Encrypts IndexedDB values (`LocalCache` & `OfflineOutbox`) using browser
 * `SubtleCrypto` `AES-256-GCM` with a non-extractable `CryptoKey` held only in RAM:
 *
 *   Envelope: `oa_web1:${ivB64Url}:${tagAndCtB64Url}`
 *     - IV: 12 bytes from `crypto.getRandomValues`
 *     - Auth tag: 128-bit (16 bytes) appended by WebCrypto AES-GCM
 *     - AAD: UTF-8 `"${namespace}\0${key}"`
 *
 * Key initialization sources (non-extractable `CryptoKey`):
 *   1. Native iOS/Android bridge one-time global (`window.__OA_LOCAL_STORAGE_KEY_B64__`),
 *      which is read once and immediately deleted from `window`.
 *   2. WebAuthn Passkey PRF output (`deriveKeyFromPrfOutput`).
 *   3. Session/account-scoped ephemeral secret (`deriveSessionStorageKey`).
 */

export const OA_WEB_ENVELOPE_PREFIX = "oa_web1:"
export const NATIVE_BRIDGE_KEY_GLOBAL = "__OA_LOCAL_STORAGE_KEY_B64__"

const EXPECTED_IV_BYTES = 12
const EXPECTED_TAG_BYTES = 16
const EXPECTED_KEY_BYTES = 32

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto
  if (!c || !c.subtle) {
    throw new Error("WebCrypto SubtleCrypto is unavailable in this environment")
  }
  return c.subtle
}

function getRandomBytes(length: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(length))
  globalThis.crypto.getRandomValues(buf)
  return buf
}

function toArrayBufferCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function fromBase64Any(encoded: string): Uint8Array<ArrayBuffer> {
  const clean = encoded.trim()
  if (clean.length === 0) return new Uint8Array(new ArrayBuffer(0))
  const normalized = clean.replace(/-/g, "+").replace(/_/g, "/")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error("Malformed base64/base64url input")
  }
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4))
  const binary = atob(normalized + pad)
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function isWebLocalEncryptedEnvelope(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(OA_WEB_ENVELOPE_PREFIX)
}

async function deriveAesGcmKeyViaHkdf(
  ikm: Uint8Array,
  saltLabel: string,
  infoLabel: string
): Promise<CryptoKey> {
  if (ikm.byteLength === 0) {
    throw new Error("HKDF input keying material must not be empty")
  }
  const subtle = getSubtle()
  const ikmCopy = toArrayBufferCopy(ikm)
  try {
    const baseKey = await subtle.importKey("raw", ikmCopy, "HKDF", false, ["deriveKey"])
    return await subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode(saltLabel),
        info: encoder.encode(infoLabel)
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    )
  } finally {
    ikmCopy.fill(0)
  }
}

/**
 * Derives a non-extractable AES-256-GCM `CryptoKey` from WebAuthn Passkey PRF output
 * scoped to `accountId` via HKDF-SHA256.
 */
export async function deriveKeyFromPrfOutput(
  prfBytes: Uint8Array,
  accountId: string
): Promise<CryptoKey> {
  const cleanAccount = accountId.trim()
  if (!cleanAccount) {
    throw new Error("accountId is required to derive a Passkey PRF storage key")
  }
  if (prfBytes.byteLength < 16) {
    throw new Error("PRF output must be at least 16 bytes")
  }
  return await deriveAesGcmKeyViaHkdf(
    prfBytes,
    "oa.web-local-at-rest.prf.v1",
    `indexeddb\0${cleanAccount}`
  )
}

/**
 * Derives a non-extractable AES-256-GCM `CryptoKey` from an ephemeral session/account
 * secret via HKDF-SHA256.
 */
export async function deriveSessionStorageKey(
  secretBytes: Uint8Array,
  accountId: string
): Promise<CryptoKey> {
  const cleanAccount = accountId.trim()
  if (!cleanAccount) {
    throw new Error("accountId is required to derive a session storage key")
  }
  if (secretBytes.byteLength < 16) {
    throw new Error("Session storage secret must be at least 16 bytes")
  }
  return await deriveAesGcmKeyViaHkdf(
    secretBytes,
    "oa.web-local-at-rest.session.v1",
    `indexeddb\0${cleanAccount}`
  )
}

/**
 * Imports a 32-byte native Keychain / AndroidKeyStore bridge key into a non-extractable
 * AES-256-GCM `CryptoKey` using domain-separated HKDF-SHA256.
 */
export async function deriveNativeBridgeStorageKey(rawKeyBytes: Uint8Array): Promise<CryptoKey> {
  if (rawKeyBytes.byteLength !== EXPECTED_KEY_BYTES) {
    throw new Error(
      `Invalid native bridge storage key length: expected ${EXPECTED_KEY_BYTES} bytes, got ${rawKeyBytes.byteLength}`
    )
  }
  return await deriveAesGcmKeyViaHkdf(
    rawKeyBytes,
    "oa.web-local-at-rest.native.v1",
    "indexeddb"
  )
}

/**
 * Encrypts `plaintext` with AES-256-GCM (`tagLength: 128`, 12-byte random IV) bound to
 * AAD `utf8("${namespace}\0${key}")` -> `oa_web1:${ivB64Url}:${tagAndCtB64Url}`.
 */
export async function encryptWebLocalString(
  cryptoKey: CryptoKey,
  namespace: string,
  key: string,
  plaintext: string
): Promise<string> {
  const subtle = getSubtle()
  const iv = getRandomBytes(EXPECTED_IV_BYTES)
  const aad = encoder.encode(`${namespace}\0${key}`)
  const ptBytes = encoder.encode(plaintext)
  const ctAndTagBuf = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: aad,
      tagLength: 128
    },
    cryptoKey,
    ptBytes
  )
  const ctAndTag = new Uint8Array(ctAndTagBuf)
  if (ctAndTag.byteLength < EXPECTED_TAG_BYTES) {
    throw new Error("AES-256-GCM encryption produced truncated output")
  }
  return `${OA_WEB_ENVELOPE_PREFIX}${toBase64Url(iv)}:${toBase64Url(ctAndTag)}`
}

/**
 * Decrypts an `oa_web1:` envelope bound to AAD `utf8("${namespace}\0${key}")`.
 * If `stored` does not start with `oa_web1:`, returns it unchanged as legacy plaintext.
 */
export async function decryptWebLocalString(
  cryptoKey: CryptoKey,
  namespace: string,
  key: string,
  stored: string
): Promise<string> {
  if (!isWebLocalEncryptedEnvelope(stored)) {
    return stored
  }
  const parts = stored.split(":")
  if (parts.length !== 3 || parts[0] !== "oa_web1") {
    throw new Error("Malformed oa_web1 envelope: expected 3 colon-separated segments")
  }
  const iv = fromBase64Any(parts[1]!)
  const ctAndTag = fromBase64Any(parts[2]!)
  if (iv.byteLength !== EXPECTED_IV_BYTES) {
    throw new Error(
      `Invalid oa_web1 IV length: expected ${EXPECTED_IV_BYTES} bytes, got ${iv.byteLength}`
    )
  }
  if (ctAndTag.byteLength < EXPECTED_TAG_BYTES) {
    throw new Error(
      `Invalid oa_web1 payload length: expected >= ${EXPECTED_TAG_BYTES} bytes, got ${ctAndTag.byteLength}`
    )
  }
  const subtle = getSubtle()
  const aad = encoder.encode(`${namespace}\0${key}`)
  const ptBuf = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: aad,
      tagLength: 128
    },
    cryptoKey,
    ctAndTag
  )
  return decoder.decode(ptBuf)
}

export interface WebLocalCryptoController {
  readonly hasActiveKey: () => boolean
  readonly getActiveKey: () => CryptoKey | null
  readonly setActiveKey: (key: CryptoKey | null) => void
  readonly clearKey: () => void
  readonly consumeNativeBridgeKey: (
    targetGlobal?: Record<string, unknown> | undefined
  ) => Promise<boolean>
  readonly ensureInitializedFromNativeBridge: () => Promise<boolean>
  readonly initFromPrfOutput: (prfBytes: Uint8Array, accountId: string) => Promise<CryptoKey>
  readonly initFromSessionSecret: (secretBytes: Uint8Array, accountId: string) => Promise<CryptoKey>
  readonly encryptJson: (namespace: string, key: string, value: unknown) => Promise<string>
  readonly decryptJson: <T>(namespace: string, key: string, stored: unknown) => Promise<T>
}

export function createWebLocalCryptoController(): WebLocalCryptoController {
  let activeKey: CryptoKey | null = null
  let pendingNativeInit: Promise<boolean> | null = null

  const consumeNativeBridgeKey = async (
    targetGlobal?: Record<string, unknown> | undefined
  ): Promise<boolean> => {
    const host =
      targetGlobal ??
      (typeof window !== "undefined"
        ? (window as unknown as Record<string, unknown>)
        : (globalThis as unknown as Record<string, unknown>))
    const raw = host[NATIVE_BRIDGE_KEY_GLOBAL]
    if (typeof raw !== "string" || raw.trim().length === 0) {
      return activeKey !== null
    }
    // Immediately scrub from window/global before awaiting WebCrypto so no subsequent script can read it.
    try {
      host[NATIVE_BRIDGE_KEY_GLOBAL] = undefined
      delete host[NATIVE_BRIDGE_KEY_GLOBAL]
    } catch {
      // best-effort deletion on frozen/non-configurable host objects
    }
    const decoded = fromBase64Any(raw)
    try {
      const derived = await deriveNativeBridgeStorageKey(decoded)
      activeKey = derived
      return true
    } finally {
      decoded.fill(0)
    }
  }

  return {
    hasActiveKey: () => activeKey !== null,
    getActiveKey: () => activeKey,
    setActiveKey: (key) => {
      activeKey = key
    },
    clearKey: () => {
      activeKey = null
      pendingNativeInit = null
    },
    consumeNativeBridgeKey,
    ensureInitializedFromNativeBridge: async () => {
      if (activeKey !== null) return true
      const host =
        typeof window !== "undefined"
          ? (window as unknown as Record<string, unknown>)
          : (globalThis as unknown as Record<string, unknown>)
      if (typeof host[NATIVE_BRIDGE_KEY_GLOBAL] !== "string") {
        return false
      }
      if (pendingNativeInit === null) {
        pendingNativeInit = consumeNativeBridgeKey(host).finally(() => {
          pendingNativeInit = null
        })
      }
      return await pendingNativeInit
    },
    initFromPrfOutput: async (prfBytes, accountId) => {
      const key = await deriveKeyFromPrfOutput(prfBytes, accountId)
      activeKey = key
      return key
    },
    initFromSessionSecret: async (secretBytes, accountId) => {
      const key = await deriveSessionStorageKey(secretBytes, accountId)
      activeKey = key
      return key
    },
    encryptJson: async (namespace, key, value) => {
      if (!activeKey) {
        throw new Error("WebLocalCrypto has no active CryptoKey")
      }
      return await encryptWebLocalString(activeKey, namespace, key, JSON.stringify(value))
    },
    decryptJson: async <T>(namespace: string, key: string, stored: unknown): Promise<T> => {
      if (!isWebLocalEncryptedEnvelope(stored)) {
        return stored as T
      }
      if (!activeKey) {
        throw new Error("Encrypted WebLocalCrypto record requires an active CryptoKey")
      }
      const plainJson = await decryptWebLocalString(activeKey, namespace, key, stored)
      return JSON.parse(plainJson) as T
    }
  }
}

export const webLocalCrypto: WebLocalCryptoController = createWebLocalCryptoController()
