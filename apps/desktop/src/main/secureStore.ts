import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface SafeStorageCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface ElectronSafeStorageLike extends SafeStorageCipher {
  getSelectedStorageBackend?: () => string;
}

export interface ResolveDesktopVaultCipherOptions {
  readonly isPackaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly userDataDir: string;
  readonly osSafeStorage: ElectronSafeStorageLike;
}

/**
 * Selects the encrypted storage cipher for `DesktopSecureStore`:
 * - On macOS and unpackaged dev builds: always uses the local `0600` AES-256-GCM
 *   vault (`local-vault.key`) so launching or upgrading OpenAgents never triggers
 *   macOS Keychain ("OpenAgents Safe Storage") password prompts.
 * - On packaged Linux: uses Electron `safeStorage` only when a real OS keyring
 *   backend (e.g. `gnome_libsecret`, `kwallet*`) is active and no existing local
 *   vault key is already in use; on headless/minimal Linux where `safeStorage` is
 *   unavailable or reports Chromium's hardcoded `"basic_text"` / `"unknown"`
 *   backend, falls back to the per-user `0600` AES-256-GCM vault.
 * - On packaged Windows: uses Electron `safeStorage` (DPAPI) when available,
 *   otherwise falls back to the local `0600` AES-256-GCM vault.
 */
export function resolveDesktopVaultCipher(
  opts: ResolveDesktopVaultCipherOptions,
): SafeStorageCipher {
  const localKeyPath = path.join(opts.userDataDir, "local-vault.key");
  const localVault = () => createLocalAesGcmCipher(localKeyPath);

  if (!opts.isPackaged || opts.platform === "darwin") {
    return localVault();
  }

  if (opts.platform === "linux" && fs.existsSync(localKeyPath)) {
    return localVault();
  }

  let available = false;
  try {
    available = opts.osSafeStorage.isEncryptionAvailable();
  } catch {
    available = false;
  }
  if (!available) {
    return localVault();
  }

  if (opts.platform === "linux") {
    try {
      const backend = opts.osSafeStorage.getSelectedStorageBackend?.();
      if (!backend || backend === "basic_text" || backend === "unknown") {
        return localVault();
      }
    } catch {
      return localVault();
    }
  }

  return opts.osSafeStorage;
}

/**
 * Atomically writes a UTF-8 file with `0600` permissions using
 * `open(0600) -> write -> fchmod(0600) -> fsync -> close -> rename`.
 * Cleans up the temporary file if any step fails.
 */
function atomicWriteFile0600(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, "w", 0o600);
    fs.writeFileSync(fd, content, { encoding: "utf8" });
    try {
      fs.fchmodSync(fd, 0o600);
    } catch {
      // Ignore non-POSIX chmod errors.
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore secondary close error.
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore secondary cleanup error.
    }
    throw err;
  }
}

/**
 * Local `0600`-hardened AES-256-GCM cipher (`iv(12) || authTag(16) || ciphertext`)
 * backed by a per-user random 32-byte key file inside `userData`.
 *
 * Avoids triggering macOS Keychain ("OpenAgents Safe Storage") password prompts on
 * unpackaged / ad-hoc-signed Electron builds while keeping secrets encrypted at rest
 * with authenticated encryption.
 */
export function createLocalAesGcmCipher(keyFilePath: string): SafeStorageCipher {
  let cachedKey: Buffer | null = null;

  const loadOrCreateKey = (): Buffer => {
    if (cachedKey) return cachedKey;
    try {
      if (fs.existsSync(keyFilePath)) {
        const raw = fs.readFileSync(keyFilePath, "utf8").trim();
        const buf = Buffer.from(raw, "base64");
        if (buf.length === 32) {
          cachedKey = buf;
          return buf;
        }
      }
    } catch {
      // Regenerate below if unreadable/corrupt.
    }
    const key = crypto.randomBytes(32);
    atomicWriteFile0600(keyFilePath, key.toString("base64"));
    cachedKey = key;
    return key;
  };

  return {
    isEncryptionAvailable: () => true,
    encryptString(plainText: string): Buffer {
      const key = loadOrCreateKey();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString(encrypted: Buffer): string {
      if (encrypted.length < 28) {
        throw new Error("Invalid AES-256-GCM payload");
      }
      const key = loadOrCreateKey();
      const iv = encrypted.subarray(0, 12);
      const tag = encrypted.subarray(12, 28);
      const body = encrypted.subarray(28);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    },
  };
}

interface StoredRecord {
  /** `"plain"` is legacy read-only and is never written by `DesktopSecureStore`. */
  readonly encoding: "safeStorage" | "plain";
  readonly value: string;
}

export class SecureStorageUnavailableError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(`Encrypted storage is unavailable; refusing to store key "${key}" in plaintext.`);
    this.name = "SecureStorageUnavailableError";
    this.key = key;
  }
}

export interface SecureStoreSetOptions {
  /**
   * Retained for caller compatibility. `DesktopSecureStore` always fails closed
   * and refuses plaintext writes whenever encryption is unavailable.
   */
  readonly requireEncrypted?: boolean;
}

export interface SecureStoreRecoveryInfo {
  readonly recoveredFromCorruption: boolean;
  readonly quarantinedPath: string | null;
  readonly droppedMalformedEntries: number;
}

interface StoreFileV1 {
  readonly version: 1;
  readonly entries: Record<string, StoredRecord>;
}

const DISALLOWED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Atomic, fail-closed encrypted KV store implementing `PlatformBridge`'s
 * `getSecureItem` / `setSecureItem` / `deleteSecureItem` on Electron.
 *
 * Uses Electron's `safeStorage` (macOS Keychain / Windows DPAPI / Linux Secret Service)
 * or `createLocalAesGcmCipher`, writing mode `0600` files via fsynced tmp + atomic
 * `renameSync`. Never falls back to plaintext writes and automatically quarantines
 * corrupted store files on startup so corrupt disk state never crashes launch.
 */
export class DesktopSecureStore {
  private readonly filePath: string;
  private readonly cipher: SafeStorageCipher | null;
  private entries: Record<string, StoredRecord> = Object.create(null);
  private recoveryInfo: SecureStoreRecoveryInfo = {
    recoveredFromCorruption: false,
    quarantinedPath: null,
    droppedMalformedEntries: 0,
  };

  constructor(filePath: string, cipher: SafeStorageCipher | null) {
    this.filePath = filePath;
    this.cipher = cipher;
    this.loadFromDisk();
  }

  get(key: string): string | undefined {
    if (!key || DISALLOWED_KEYS.has(key)) return undefined;
    const rec = Object.prototype.hasOwnProperty.call(this.entries, key)
      ? this.entries[key]
      : undefined;
    if (!rec) return undefined;
    if (rec.encoding === "safeStorage") {
      if (!this.cipher?.isEncryptionAvailable()) {
        return undefined;
      }
      try {
        return this.cipher.decryptString(Buffer.from(rec.value, "base64"));
      } catch {
        return undefined;
      }
    }
    return rec.value;
  }

  set(key: string, value: string, _options?: SecureStoreSetOptions): void {
    if (!key || DISALLOWED_KEYS.has(key)) return;
    if (!this.cipher?.isEncryptionAvailable()) {
      throw new SecureStorageUnavailableError(key);
    }

    const encrypted = this.cipher.encryptString(value);
    const hadPrevious = Object.prototype.hasOwnProperty.call(this.entries, key);
    const previous = hadPrevious ? this.entries[key] : undefined;

    this.entries[key] = {
      encoding: "safeStorage",
      value: encrypted.toString("base64"),
    };

    try {
      this.flushToDisk();
    } catch (err) {
      if (hadPrevious && previous) {
        this.entries[key] = previous;
      } else {
        delete this.entries[key];
      }
      throw err;
    }
  }

  delete(key: string): void {
    if (!key || DISALLOWED_KEYS.has(key)) return;
    if (!Object.prototype.hasOwnProperty.call(this.entries, key)) return;

    const previous = this.entries[key];
    delete this.entries[key];
    try {
      this.flushToDisk();
    } catch (err) {
      if (previous) {
        this.entries[key] = previous;
      }
      throw err;
    }
  }

  isEncrypted(): boolean {
    return this.cipher?.isEncryptionAvailable() === true;
  }

  getRecoveryInfo(): SecureStoreRecoveryInfo {
    return this.recoveryInfo;
  }

  private quarantineCorruptFile(): string | null {
    const quarantinedPath = `${this.filePath}.corrupt-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    try {
      if (fs.existsSync(this.filePath) && fs.lstatSync(this.filePath).isFile()) {
        fs.renameSync(this.filePath, quarantinedPath);
        return quarantinedPath;
      }
    } catch {
      // Best-effort quarantine; never crash startup if rename fails.
    }
    return null;
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (
        !isPlainObject(parsed) ||
        parsed.version !== 1 ||
        !isPlainObject(parsed.entries)
      ) {
        const quarantinedPath = this.quarantineCorruptFile();
        this.entries = Object.create(null);
        this.recoveryInfo = {
          recoveredFromCorruption: true,
          quarantinedPath,
          droppedMalformedEntries: 0,
        };
        return;
      }

      const cleanEntries: Record<string, StoredRecord> = Object.create(null);
      let droppedMalformedEntries = 0;
      for (const [key, rec] of Object.entries(parsed.entries)) {
        if (
          !key ||
          DISALLOWED_KEYS.has(key) ||
          !isPlainObject(rec) ||
          (rec.encoding !== "safeStorage" && rec.encoding !== "plain") ||
          typeof rec.value !== "string"
        ) {
          droppedMalformedEntries += 1;
          continue;
        }
        cleanEntries[key] = {
          encoding: rec.encoding,
          value: rec.value,
        };
      }
      this.entries = cleanEntries;
      this.recoveryInfo = {
        recoveredFromCorruption: droppedMalformedEntries > 0,
        quarantinedPath: null,
        droppedMalformedEntries,
      };
    } catch {
      const quarantinedPath = this.quarantineCorruptFile();
      this.entries = Object.create(null);
      this.recoveryInfo = {
        recoveredFromCorruption: true,
        quarantinedPath,
        droppedMalformedEntries: 0,
      };
    }
  }

  private flushToDisk(): void {
    const entriesObj: Record<string, StoredRecord> = {};
    for (const key of Object.keys(this.entries)) {
      const rec = this.entries[key];
      if (rec) {
        entriesObj[key] = rec;
      }
    }
    const payload: StoreFileV1 = { version: 1, entries: entriesObj };
    atomicWriteFile0600(this.filePath, JSON.stringify(payload, null, 2));
  }
}
