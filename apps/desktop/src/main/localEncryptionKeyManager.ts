// Firm reason: 6 (Desktop Layer 1 Device Local Master Key Manager wrapping DLMK via Electron safeStorage + HKDF-SHA256 store subkeys + AES-256-GCM field cipher for Wave E2).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  isLocalEncryptedField,
  OA_LOCAL_ENVELOPE_PREFIX,
  openLocalField,
  sealLocalField
} from "@openagentsinc/agent/localFieldCipher.ts"

export { isLocalEncryptedField, OA_LOCAL_ENVELOPE_PREFIX, openLocalField, sealLocalField }

export const DLMK_HKDF_SALT = "oa.local-at-rest.v1"
const DLMK_BYTES = 32
const SCRYPT_N = 131072
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_MAXMEM = 256 * 1024 * 1024

export interface LocalKeySafeStorage {
  readonly isEncryptionAvailable: () => boolean
  readonly encryptString: (plainText: string) => Buffer
  readonly decryptString: (encrypted: Buffer) => string
}

export interface DesktopLocalKeyManagerOptions {
  /** Electron `safeStorage` (or mock in tests). */
  readonly safeStorage?: LocalKeySafeStorage | undefined
  /** Path for wrapped DLMK bytes (defaults to `~/.config/openagents/local-dlmk.enc`). */
  readonly keyFilePath?: string | undefined
  /** Optional home directory override used for default `keyFilePath`. */
  readonly homeDir?: string | undefined
  /**
   * Optional headless/test passphrase fallback derived via `scryptSync(N=131072, r=8, p=1)`.
   * Used only when `safeStorage` is unavailable or explicitly bypassed.
   */
  readonly passphrase?: string | undefined
  /** Optional 32-byte salt for passphrase derivation (otherwise persisted at `${keyFilePath}.salt`). */
  readonly passphraseSalt?: Uint8Array | undefined
  /** Optional explicit 32-byte in-memory key for isolated unit tests. */
  readonly testKey?: Uint8Array | undefined
}

export function defaultLocalDlmkPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".config", "openagents", "local-dlmk.enc")
}

function writeFileAtomically0600(filePath: string, data: Buffer): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dir, 0o700)
    } catch (err) { recordNonFatalError("desktop/local-key-manager", err, "chmod-key-dir") }
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, data, { mode: 0o600 })
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(tmpPath, 0o600)
    } catch (err) { recordNonFatalError("desktop/local-key-manager", err, "chmod-tmp-key-file") }
  }
  fs.renameSync(tmpPath, filePath)
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600)
    } catch (err) { recordNonFatalError("desktop/local-key-manager", err, "chmod-key-file") }
  }
}

function loadOrCreatePassphraseSalt(
  keyFilePath: string,
  explicitSalt?: Uint8Array | undefined
): Buffer {
  if (explicitSalt) {
    if (explicitSalt.byteLength < 16) {
      throw new Error("Passphrase salt must be at least 16 bytes")
    }
    return Buffer.from(explicitSalt)
  }
  const saltPath = `${keyFilePath}.salt`
  if (fs.existsSync(saltPath)) {
    const existing = fs.readFileSync(saltPath)
    if (existing.byteLength >= 16) return existing
  }
  const fresh = crypto.randomBytes(32)
  writeFileAtomically0600(saltPath, fresh)
  return fresh
}

/**
 * Manages the Desktop Device Local Master Key (`DLMK`) for Layer 1 at-rest encryption.
 *
 * - Persists a 256-bit OS-CSPRNG `DLMK` wrapped via Electron `safeStorage` at
 *   `~/.config/openagents/local-dlmk.enc` (`0o700` dir, `0o600` file).
 * - Derives domain-separated 32-byte subkeys per store via
 *   `HKDF-SHA256(ikm = dlmk, salt = "oa.local-at-rest.v1", info = storeName)`.
 * - Fails closed when `safeStorage` is unavailable and no explicit passphrase/test key is provided.
 * - Zeroizes `dlmk` and all cached derived subkeys in RAM on `dispose()`.
 */
export class DesktopLocalKeyManager {
  readonly keyFilePath: string
  readonly mode: "safe_storage" | "passphrase" | "test_key"
  private readonly dlmk: Buffer
  private readonly subkeyCache = new Map<string, Buffer>()
  private disposed = false

  constructor(opts: DesktopLocalKeyManagerOptions = {}) {
    this.keyFilePath = opts.keyFilePath?.trim()
      ? path.resolve(opts.keyFilePath.trim())
      : defaultLocalDlmkPath(opts.homeDir)

    if (opts.testKey !== undefined) {
      if (!(opts.testKey instanceof Uint8Array) || opts.testKey.byteLength !== DLMK_BYTES) {
        throw new Error(`testKey must be exactly ${DLMK_BYTES} bytes`)
      }
      this.dlmk = Buffer.from(opts.testKey)
      this.mode = "test_key"
      return
    }

    const ss = opts.safeStorage
    if (ss && ss.isEncryptionAvailable()) {
      this.dlmk = this.loadOrCreateWrappedDlmk(ss)
      this.mode = "safe_storage"
      return
    }

    if (typeof opts.passphrase === "string" && opts.passphrase.length > 0) {
      const salt = loadOrCreatePassphraseSalt(this.keyFilePath, opts.passphraseSalt)
      this.dlmk = crypto.scryptSync(opts.passphrase, salt, DLMK_BYTES, {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: SCRYPT_MAXMEM
      })
      this.mode = "passphrase"
      return
    }

    throw new Error(
      "Desktop local at-rest encryption unavailable: OS keyring/safeStorage is not available and no passphrase was provided"
    )
  }

  private loadOrCreateWrappedDlmk(ss: LocalKeySafeStorage): Buffer {
    if (fs.existsSync(this.keyFilePath)) {
      const wrapped = fs.readFileSync(this.keyFilePath)
      const unwrappedB64 = ss.decryptString(wrapped).trim()
      const decoded = Buffer.from(unwrappedB64, "base64")
      if (decoded.byteLength !== DLMK_BYTES) {
        decoded.fill(0)
        throw new Error(
          `Corrupted wrapped DLMK at ${this.keyFilePath}: expected ${DLMK_BYTES} bytes, got ${decoded.byteLength}`
        )
      }
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(path.dirname(this.keyFilePath), 0o700)
          fs.chmodSync(this.keyFilePath, 0o600)
        } catch (err) { recordNonFatalError("desktop/local-key-manager", err, "chmod-existing-key-file") }
      }
      return decoded
    }

    const fresh = crypto.randomBytes(DLMK_BYTES)
    try {
      const wrapped = ss.encryptString(fresh.toString("base64"))
      writeFileAtomically0600(this.keyFilePath, wrapped)
      return fresh
    } catch (err) {
      fresh.fill(0)
      throw err
    }
  }

  isDisposed(): boolean {
    return this.disposed
  }

  /**
   * Derives a domain-separated 32-byte subkey for `storeName` using
   * `HKDF-SHA256(ikm = dlmk, salt = "oa.local-at-rest.v1", info = storeName)`.
   */
  deriveStoreKey(storeName: string): Uint8Array {
    if (this.disposed) {
      throw new Error("DesktopLocalKeyManager has been disposed")
    }
    const cleanName = storeName.trim()
    if (!cleanName) {
      throw new Error("storeName is required for HKDF subkey derivation")
    }
    const cached = this.subkeyCache.get(cleanName)
    if (cached) {
      return cached
    }
    const derived = Buffer.from(
      crypto.hkdfSync(
        "sha256",
        this.dlmk,
        Buffer.from(DLMK_HKDF_SALT, "utf8"),
        Buffer.from(cleanName, "utf8"),
        DLMK_BYTES
      )
    )
    this.subkeyCache.set(cleanName, derived)
    return derived
  }

  /**
   * Zeroizes the master DLMK and every cached store subkey in RAM.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.dlmk.fill(0)
    for (const subkey of this.subkeyCache.values()) {
      subkey.fill(0)
    }
    this.subkeyCache.clear()
  }
}
