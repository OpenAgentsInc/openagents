import { execFileSync } from "node:child_process"
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Effect } from "effect"
import {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  normalizeMnemonicPhrase,
  scrubBip39MnemonicsInText,
  validateBip39Mnemonic
} from "./bip39Nip06.ts"
import { WalletCustodyError } from "./errors.ts"

function formatCustodyErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return scrubBip39MnemonicsInText(raw).text
}

export const WALLET_KEYCHAIN_SERVICE = "openagents.wallet"
export const WALLET_KEYCHAIN_ACCOUNT = "primary-mnemonic"
export const SPARK_KEYCHAIN_SERVICE = "com.openagents.app.spark" as const
export const SPARK_KEYCHAIN_ACCOUNT = "seed-v1" as const
const LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE = "openagents.trace-seller.wallet"
const LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT = "spark-mnemonic"

export const ENCRYPTED_SEED_ENVELOPE_VERSION = "openagents.wallet-seed-enc.v1" as const
export const DPAPI_SEED_ENVELOPE_VERSION = "openagents.wallet-seed-dpapi.v1" as const

export interface EncryptedSeedEnvelopeV1 {
  readonly version: typeof ENCRYPTED_SEED_ENVELOPE_VERSION
  readonly kdf: "scrypt"
  readonly saltHex: string
  readonly ivHex: string
  readonly tagHex: string
  readonly ciphertextHex: string
}

export interface DpapiSeedEnvelopeV1 {
  readonly version: typeof DPAPI_SEED_ENVELOPE_VERSION
  readonly scope: "CurrentUser"
  readonly entropyHex: string
  readonly protectedBase64: string
}

export interface WindowsDpapiProvider {
  readonly protect: (plainBytes: Uint8Array, entropyBytes: Uint8Array) => Uint8Array
  readonly unprotect: (protectedBytes: Uint8Array, entropyBytes: Uint8Array) => Uint8Array
}

export interface WalletPaths {
  readonly walletDir: string
  readonly storageDir: string
  /** Canonical encrypted seed envelope path (`seed-v1.enc`). */
  readonly seedPath: string
  readonly encryptedSeedPath: string
  /** Legacy plaintext seed file (`seed.mnemonic`), read-only for migration and removed on write. */
  readonly legacyPlaintextSeedPath: string
  readonly statePath: string
  readonly policyPath: string
  readonly legacyTraceSellerEncryptedSeedPath: string
  readonly legacyTraceSellerSeedPath: string
}

export interface WalletSeedMaterial {
  readonly mnemonic: string
  readonly pubkeyHex: string
  readonly npub: string
  readonly storageBackend: "keychain" | "dpapi" | "file" | "env"
  readonly seedPath: string
  readonly newlyCreated: boolean
}

export interface WalletCustodyOptions {
  readonly homeDir?: string | undefined
  readonly walletDir?: string | undefined
  readonly network?: "mainnet" | "regtest" | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly allowKeychain?: boolean | undefined
  readonly allowDpapi?: boolean | undefined
  readonly dpapiProvider?: WindowsDpapiProvider | undefined
  readonly passphrase?: string | undefined
}

const deriveWrappingKey = (salt: Buffer, passphrase?: string): Buffer => {
  const secretMaterial =
    passphrase && passphrase.length > 0
      ? `oa-seed-passphrase:${passphrase}`
      : `oa-seed-host:${os.hostname()}:${os.userInfo().username}:openagents.spark.v1`
  return crypto.scryptSync(secretMaterial, salt, 32)
}

export const sealMnemonicEnvelope = (
  mnemonic: string,
  passphrase?: string
): EncryptedSeedEnvelopeV1 => {
  const normalized = normalizeMnemonicPhrase(mnemonic)
  if (!validateBip39Mnemonic(normalized)) {
    throw new Error("Cannot encrypt invalid BIP-39 mnemonic phrase.")
  }
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveWrappingKey(salt, passphrase)
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
    cipher.setAAD(Buffer.from(ENCRYPTED_SEED_ENVELOPE_VERSION, "utf8"))
    const ciphertext = Buffer.concat([cipher.update(normalized, "utf8"), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      version: ENCRYPTED_SEED_ENVELOPE_VERSION,
      kdf: "scrypt",
      saltHex: salt.toString("hex"),
      ivHex: iv.toString("hex"),
      tagHex: tag.toString("hex"),
      ciphertextHex: ciphertext.toString("hex")
    }
  } finally {
    key.fill(0)
  }
}

export const openMnemonicEnvelope = (
  envelope: EncryptedSeedEnvelopeV1,
  passphrase?: string
): string => {
  if (envelope.version !== ENCRYPTED_SEED_ENVELOPE_VERSION) {
    throw new Error(`Unsupported encrypted seed envelope version: ${String(envelope.version)}`)
  }
  const salt = Buffer.from(envelope.saltHex, "hex")
  const iv = Buffer.from(envelope.ivHex, "hex")
  const tag = Buffer.from(envelope.tagHex, "hex")
  const ciphertext = Buffer.from(envelope.ciphertextHex, "hex")
  const key = deriveWrappingKey(salt, passphrase)
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAAD(Buffer.from(ENCRYPTED_SEED_ENVELOPE_VERSION, "utf8"))
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
    const normalized = normalizeMnemonicPhrase(plain)
    if (!validateBip39Mnemonic(normalized)) {
      throw new Error("Decrypted wallet seed failed BIP-39 validation.")
    }
    return normalized
  } finally {
    key.fill(0)
  }
}

export function resolveWalletPaths(options: WalletCustodyOptions = {}): WalletPaths {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const network = options.network ?? resolveWalletNetwork(env)
  const explicitDir =
    options.walletDir ?? env.OPENAGENTS_WALLET_DIR?.trim() ?? env.OA_WALLET_DIR?.trim()
  const walletDir =
    explicitDir && explicitDir.length > 0
      ? path.resolve(explicitDir)
      : path.join(homeDir, ".openagents", "wallet")

  const encryptedSeedPath = path.join(walletDir, "seed-v1.enc")

  return {
    walletDir,
    storageDir: path.join(walletDir, `spark-${network}`),
    seedPath: encryptedSeedPath,
    encryptedSeedPath,
    legacyPlaintextSeedPath: path.join(walletDir, "seed.mnemonic"),
    statePath: path.join(walletDir, "state.json"),
    policyPath: path.join(walletDir, "policy.json"),
    legacyTraceSellerEncryptedSeedPath: path.join(
      homeDir,
      ".openagents",
      "trace-seller",
      "wallet-seed.enc"
    ),
    legacyTraceSellerSeedPath: path.join(
      homeDir,
      ".openagents",
      "trace-seller",
      "wallet",
      "seed.mnemonic"
    )
  }
}

export function resolveWalletNetwork(
  env: NodeJS.ProcessEnv = process.env
): "mainnet" | "regtest" {
  const raw = env.OPENAGENTS_WALLET_NETWORK?.trim().toLowerCase()
  return raw === "regtest" ? "regtest" : "mainnet"
}

function isIsolatedDirectory(options: WalletCustodyOptions): boolean {
  const env = options.env ?? process.env
  if (options.walletDir !== undefined || env.OPENAGENTS_WALLET_DIR || env.OA_WALLET_DIR) {
    return true
  }
  if (options.homeDir !== undefined && path.resolve(options.homeDir) !== path.resolve(os.homedir())) {
    return true
  }
  return false
}

function resolveEffectiveMacLoginKeychainPath(
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const envHome = env.HOME?.trim();
  const effectiveHome = envHome && envHome.length > 0 ? envHome : homeDir;
  if (path.resolve(effectiveHome) !== path.resolve(homeDir)) {
    return null;
  }
  const loginKeychain = path.join(effectiveHome, "Library", "Keychains", "login.keychain-db");
  if (!fs.existsSync(loginKeychain)) {
    return null;
  }
  return loginKeychain;
}

function shouldUseMacKeychain(options: WalletCustodyOptions): boolean {
  const env = options.env ?? process.env
  if (options.allowKeychain === false) return false
  if (isIsolatedDirectory(options)) {
    // Explicit isolated directory (e.g. tests or multi-wallet profiles) uses encrypted file custody
    // so it never collides with the user's primary macOS Keychain slot.
    return false
  }
  if (process.platform !== "darwin") return false
  if (
    env.OA_WALLET_DISABLE_KEYCHAIN === "1" ||
    env.OA_WALLET_NO_KEYCHAIN === "1" ||
    env.OA_TRACE_SELLER_DISABLE_KEYCHAIN === "1" ||
    env.OA_TRACE_SELLER_NO_KEYCHAIN === "1" ||
    env.VITEST !== undefined ||
    env.CI === "true" ||
    env.CI === "1" ||
    "parentPort" in process
  ) {
    return false
  }
  const homeDir = options.homeDir ?? os.homedir()
  if (!resolveEffectiveMacLoginKeychainPath(homeDir, env)) {
    return false
  }
  return true
}

function escapeSecurityInteractiveArg(value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error("Keychain interactive argument cannot contain CR, LF, or NUL bytes.")
  }
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${escaped}"`
}

/**
 * Formats an `add-generic-password` command line for `/usr/bin/security -i` stdin so
 * ZERO secret bytes ever appear on process `argv`.
 */
export function buildSecurityAddGenericPasswordStdin(
  service: string,
  account: string,
  secret: string
): string {
  if (!service || !account) {
    throw new Error("Keychain service and account names must be non-empty.")
  }
  return `add-generic-password -U -s ${escapeSecurityInteractiveArg(service)} -a ${escapeSecurityInteractiveArg(account)} -w ${escapeSecurityInteractiveArg(secret)}\n`
}

export function readMacKeychainSecret(service: string, account: string): string | null {
  if (process.platform !== "darwin") return null
  if (
    process.env.OA_WALLET_DISABLE_KEYCHAIN === "1" ||
    process.env.OA_WALLET_NO_KEYCHAIN === "1" ||
    "parentPort" in process
  ) {
    return null
  }
  const loginKeychain = resolveEffectiveMacLoginKeychainPath(os.homedir(), process.env)
  if (!loginKeychain) return null
  try {
    const out = execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-a", account, "-w", loginKeychain],
      { stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 }
    )
    const trimmed = out.toString("utf8").trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

export function writeMacKeychainSecret(service: string, account: string, secret: string): boolean {
  if (process.platform !== "darwin") return false
  if (
    process.env.OA_WALLET_DISABLE_KEYCHAIN === "1" ||
    process.env.OA_WALLET_NO_KEYCHAIN === "1" ||
    "parentPort" in process
  ) {
    return false
  }
  const loginKeychain = resolveEffectiveMacLoginKeychainPath(os.homedir(), process.env)
  if (!loginKeychain) return false
  try {
    const stdinPayload = `${buildSecurityAddGenericPasswordStdin(service, account, secret).trimEnd()} ${escapeSecurityInteractiveArg(loginKeychain)}\n`
    execFileSync("/usr/bin/security", ["-i"], {
      input: stdinPayload,
      stdio: ["pipe", "ignore", "pipe"],
      timeout: 5_000
    })
    return true
  } catch {
    return false
  }
}

export function deleteMacKeychainSecret(service: string, account: string): boolean {
  if (process.platform !== "darwin") return false
  if (
    process.env.OA_WALLET_DISABLE_KEYCHAIN === "1" ||
    process.env.OA_WALLET_NO_KEYCHAIN === "1" ||
    "parentPort" in process
  ) {
    return false
  }
  const loginKeychain = resolveEffectiveMacLoginKeychainPath(os.homedir(), process.env)
  if (!loginKeychain) return false
  try {
    execFileSync(
      "/usr/bin/security",
      ["delete-generic-password", "-s", service, "-a", account, loginKeychain],
      {
        stdio: ["ignore", "ignore", "ignore"],
        timeout: 3_000
      }
    )
    return true
  } catch {
    return false
  }
}

const WINDOWS_DPAPI_PROTECT_PS = [
  "Add-Type -AssemblyName System.Security",
  "$line = [Console]::In.ReadToEnd().Trim()",
  "$parts = $line.Split(':', 2)",
  "$entropy = [Convert]::FromBase64String($parts[0])",
  "$plain = [Convert]::FromBase64String($parts[1])",
  "$enc = [System.Security.Cryptography.ProtectedData]::Protect($plain, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($enc))"
].join("; ")

const WINDOWS_DPAPI_UNPROTECT_PS = [
  "Add-Type -AssemblyName System.Security",
  "$line = [Console]::In.ReadToEnd().Trim()",
  "$parts = $line.Split(':', 2)",
  "$entropy = [Convert]::FromBase64String($parts[0])",
  "$enc = [Convert]::FromBase64String($parts[1])",
  "$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
  "[Console]::Out.Write([Convert]::ToBase64String($plain))"
].join("; ")

const nativeWindowsDpapiProvider: WindowsDpapiProvider = {
  protect(plainBytes, entropyBytes) {
    const stdinPayload = `${Buffer.from(entropyBytes).toString("base64")}:${Buffer.from(plainBytes).toString("base64")}\n`
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_DPAPI_PROTECT_PS],
      { input: stdinPayload, stdio: ["pipe", "pipe", "ignore"], timeout: 5_000 }
    )
    return Buffer.from(out.toString("utf8").trim(), "base64")
  },
  unprotect(protectedBytes, entropyBytes) {
    const stdinPayload = `${Buffer.from(entropyBytes).toString("base64")}:${Buffer.from(protectedBytes).toString("base64")}\n`
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_DPAPI_UNPROTECT_PS],
      { input: stdinPayload, stdio: ["pipe", "pipe", "ignore"], timeout: 5_000 }
    )
    return Buffer.from(out.toString("utf8").trim(), "base64")
  }
}

export function sealMnemonicDpapiEnvelope(
  mnemonic: string,
  provider: WindowsDpapiProvider = nativeWindowsDpapiProvider
): DpapiSeedEnvelopeV1 {
  const normalized = normalizeMnemonicPhrase(mnemonic)
  if (!validateBip39Mnemonic(normalized)) {
    throw new Error("Cannot DPAPI-protect invalid BIP-39 mnemonic phrase.")
  }
  const entropy = crypto.randomBytes(16)
  const plainBuf = Buffer.from(normalized, "utf8")
  try {
    const protectedBytes = provider.protect(plainBuf, entropy)
    return {
      version: DPAPI_SEED_ENVELOPE_VERSION,
      scope: "CurrentUser",
      entropyHex: entropy.toString("hex"),
      protectedBase64: Buffer.from(protectedBytes).toString("base64")
    }
  } finally {
    plainBuf.fill(0)
  }
}

export function openMnemonicDpapiEnvelope(
  envelope: DpapiSeedEnvelopeV1,
  provider: WindowsDpapiProvider = nativeWindowsDpapiProvider
): string {
  if (envelope.version !== DPAPI_SEED_ENVELOPE_VERSION) {
    throw new Error(`Unsupported DPAPI seed envelope version: ${String(envelope.version)}`)
  }
  const entropy = Buffer.from(envelope.entropyHex, "hex")
  const protectedBytes = Buffer.from(envelope.protectedBase64, "base64")
  const plainBytes = Buffer.from(provider.unprotect(protectedBytes, entropy))
  try {
    const normalized = normalizeMnemonicPhrase(plainBytes.toString("utf8"))
    if (!validateBip39Mnemonic(normalized)) {
      throw new Error("DPAPI-unprotected wallet seed failed BIP-39 validation.")
    }
    return normalized
  } finally {
    plainBytes.fill(0)
  }
}

function resolveDpapiProvider(options: WalletCustodyOptions): WindowsDpapiProvider | null {
  const env = options.env ?? process.env
  if (options.allowDpapi === false || env.OA_WALLET_DISABLE_DPAPI === "1") return null
  if (options.dpapiProvider) return options.dpapiProvider
  if (process.platform === "win32") return nativeWindowsDpapiProvider
  return null
}

function readPlaintextSeedFile(seedPath: string): string | null {
  try {
    const content = fs.readFileSync(seedPath, "utf8").trim()
    return content.length > 0 ? content : null
  } catch {
    return null
  }
}

function readEncryptedSeedFile(
  encPath: string,
  passphrase?: string,
  dpapiProvider?: WindowsDpapiProvider | null
):
  | { readonly found: false }
  | { readonly found: true; readonly mnemonic: string; readonly backend: "file" | "dpapi" } {
  let raw: string
  try {
    raw = fs.readFileSync(encPath, "utf8")
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === "ENOENT") return { found: false }
    throw error
  }
  const parsed = JSON.parse(raw) as EncryptedSeedEnvelopeV1 | DpapiSeedEnvelopeV1
  if (parsed.version === DPAPI_SEED_ENVELOPE_VERSION) {
    const mnemonic = openMnemonicDpapiEnvelope(
      parsed,
      dpapiProvider ?? nativeWindowsDpapiProvider
    )
    return { found: true, mnemonic, backend: "dpapi" }
  }
  const mnemonic = openMnemonicEnvelope(parsed as EncryptedSeedEnvelopeV1, passphrase)
  return { found: true, mnemonic, backend: "file" }
}

let seedWriteSeq = 0

function writeDpapiSeedFile(
  encPath: string,
  mnemonic: string,
  provider: WindowsDpapiProvider
): void {
  const dir = path.dirname(encPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const envelope = sealMnemonicDpapiEnvelope(mnemonic, provider)
  const tmpPath = `${encPath}.${process.pid}.${Date.now()}.${++seedWriteSeq}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmpPath, encPath)
}

function writeEncryptedSeedFile(encPath: string, mnemonic: string, passphrase?: string): void {
  const dir = path.dirname(encPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
  const envelope = sealMnemonicEnvelope(mnemonic, passphrase)
  const tmpPath = `${encPath}.${process.pid}.${Date.now()}.${++seedWriteSeq}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmpPath, encPath)
  try {
    fs.chmodSync(encPath, 0o600)
  } catch {
    // Ignore
  }
}

function removeFileIfPresent(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath)
    }
  } catch {
    // Non-fatal cleanup
  }
}

function resolvePassphrase(options: WalletCustodyOptions): string | undefined {
  const env = options.env ?? process.env
  return options.passphrase ?? env.OA_WALLET_PASSPHRASE
}

function buildSeedMaterialSync(
  mnemonic: string,
  storageBackend: "keychain" | "dpapi" | "file" | "env",
  seedPath: string,
  newlyCreated: boolean
): WalletSeedMaterial {
  const normalized = normalizeMnemonicPhrase(mnemonic)
  if (!validateBip39Mnemonic(normalized)) {
    throw new WalletCustodyError({
      code: "invalid_mnemonic",
      message: "Invalid BIP-39 mnemonic (must be valid 12 or 24 English words with valid checksum)."
    })
  }
  const keypair = deriveNip06AgentIdentity(normalized)
  return {
    mnemonic: normalized,
    pubkeyHex: keypair.pubkeyHex,
    npub: keypair.npub,
    storageBackend,
    seedPath,
    newlyCreated
  }
}

function buildSeedMaterial(
  mnemonic: string,
  storageBackend: "keychain" | "dpapi" | "file" | "env",
  seedPath: string,
  newlyCreated: boolean
): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
  return Effect.try({
    try: () => buildSeedMaterialSync(mnemonic, storageBackend, seedPath, newlyCreated),
    catch: (error) =>
      error instanceof WalletCustodyError
        ? error
        : new WalletCustodyError({
            code: "invalid_mnemonic",
            message: formatCustodyErrorDetail(error)
          })
  })
}

/**
 * Read an already-initialized wallet seed without creating a new one.
 * Checks:
 *   1. `OPENAGENTS_WALLET_MNEMONIC` / `OA_WALLET_MNEMONIC` env override
 *   2. macOS Keychain (`openagents.wallet` / `primary-mnemonic`) when enabled
 *   3. Encrypted envelope `~/.openagents/wallet/seed-v1.enc` (`0600`, AES-256-GCM)
 *   4. Backward-compat plaintext `~/.openagents/wallet/seed.mnemonic`
 *   5. Legacy Spark / Trace Seller Keychain (`com.openagents.app.spark` / `seed-v1`,
 *      `openagents.trace-seller.wallet` / `spark-mnemonic`) and legacy files
 */
export function readExistingWalletSeed(
  options: WalletCustodyOptions = {}
): Effect.Effect<WalletSeedMaterial | null, WalletCustodyError> {
  const env = options.env ?? process.env
  const paths = resolveWalletPaths(options)
  const passphrase = resolvePassphrase(options)

  const envMnemonic = env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()
  if (envMnemonic && envMnemonic.length > 0) {
    return buildSeedMaterial(envMnemonic, "env", paths.encryptedSeedPath, false)
  }

  const useKeychain = shouldUseMacKeychain(options)
  if (useKeychain) {
    const kc = readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT)
    if (kc) {
      return buildSeedMaterial(kc, "keychain", paths.encryptedSeedPath, false)
    }
  }

  return Effect.gen(function* () {
    const dpapi = resolveDpapiProvider(options)
    const encResult = yield* Effect.try({
      try: () => readEncryptedSeedFile(paths.encryptedSeedPath, passphrase, dpapi),
      catch: (error) =>
        new WalletCustodyError({
          code: "seed_decrypt_failed",
          message: `Failed to decrypt wallet seed (${paths.encryptedSeedPath}): ${formatCustodyErrorDetail(error)}`
        })
    })
    if (encResult.found) {
      return yield* buildSeedMaterial(
        encResult.mnemonic,
        encResult.backend,
        paths.encryptedSeedPath,
        false
      )
    }

    const legacyPlaintext = readPlaintextSeedFile(paths.legacyPlaintextSeedPath)
    if (legacyPlaintext) {
      return yield* buildSeedMaterial(
        legacyPlaintext,
        "file",
        paths.legacyPlaintextSeedPath,
        false
      )
    }

    // Transparent migration from existing Spark / trace-seller wallet when using default home
    if (!isIsolatedDirectory(options)) {
      if (useKeychain) {
        const legacySparkKc = readMacKeychainSecret(SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT)
        if (legacySparkKc) {
          return yield* buildSeedMaterial(legacySparkKc, "keychain", paths.encryptedSeedPath, false)
        }
        const legacyTraceSellerKc = readMacKeychainSecret(
          LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE,
          LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT
        )
        if (legacyTraceSellerKc) {
          return yield* buildSeedMaterial(
            legacyTraceSellerKc,
            "keychain",
            paths.encryptedSeedPath,
            false
          )
        }
      }

      const legacyTraceSellerEnc = yield* Effect.try({
        try: () => readEncryptedSeedFile(paths.legacyTraceSellerEncryptedSeedPath, passphrase),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_decrypt_failed",
            message: `Failed to decrypt legacy trace-seller wallet seed (${paths.legacyTraceSellerEncryptedSeedPath}): ${formatCustodyErrorDetail(error)}`
          })
      })
      if (legacyTraceSellerEnc.found) {
        return yield* buildSeedMaterial(
          legacyTraceSellerEnc.mnemonic,
          "file",
          paths.legacyTraceSellerEncryptedSeedPath,
          false
        )
      }

      const legacyFile = readPlaintextSeedFile(paths.legacyTraceSellerSeedPath)
      if (legacyFile) {
        return yield* buildSeedMaterial(legacyFile, "file", paths.legacyTraceSellerSeedPath, false)
      }
    }

    return null
  })
}

/**
 * Synchronous counterpart to `readExistingWalletSeed` for non-Effect call sites
 * (e.g., trace-seller/earn identity lookup across macOS Keychain, encrypted
 * `seed-v1.enc`, and legacy trace-seller files).
 */
export function readExistingWalletSeedSync(
  options: WalletCustodyOptions = {}
): WalletSeedMaterial | null {
  const env = options.env ?? process.env
  const paths = resolveWalletPaths(options)
  const passphrase = resolvePassphrase(options)

  const envMnemonic = env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()
  if (envMnemonic && envMnemonic.length > 0) {
    return buildSeedMaterialSync(envMnemonic, "env", paths.encryptedSeedPath, false)
  }

  const useKeychain = shouldUseMacKeychain(options)
  if (useKeychain) {
    const kc = readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT)
    if (kc) {
      return buildSeedMaterialSync(kc, "keychain", paths.encryptedSeedPath, false)
    }
  }

  const dpapi = resolveDpapiProvider(options)
  let encResult:
    | { readonly found: false }
    | { readonly found: true; readonly mnemonic: string; readonly backend: "file" | "dpapi" }
  try {
    encResult = readEncryptedSeedFile(paths.encryptedSeedPath, passphrase, dpapi)
  } catch (error) {
    throw new WalletCustodyError({
      code: "seed_decrypt_failed",
      message: `Failed to decrypt wallet seed (${paths.encryptedSeedPath}): ${formatCustodyErrorDetail(error)}`
    })
  }
  if (encResult.found) {
    return buildSeedMaterialSync(
      encResult.mnemonic,
      encResult.backend,
      paths.encryptedSeedPath,
      false
    )
  }

  const legacyPlaintext = readPlaintextSeedFile(paths.legacyPlaintextSeedPath)
  if (legacyPlaintext) {
    return buildSeedMaterialSync(legacyPlaintext, "file", paths.legacyPlaintextSeedPath, false)
  }

  if (!isIsolatedDirectory(options)) {
    if (useKeychain) {
      const legacySparkKc = readMacKeychainSecret(SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT)
      if (legacySparkKc) {
        return buildSeedMaterialSync(legacySparkKc, "keychain", paths.encryptedSeedPath, false)
      }
      const legacyTraceSellerKc = readMacKeychainSecret(
        LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE,
        LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT
      )
      if (legacyTraceSellerKc) {
        return buildSeedMaterialSync(
          legacyTraceSellerKc,
          "keychain",
          paths.encryptedSeedPath,
          false
        )
      }
    }

    let legacyTraceSellerEnc:
      | { readonly found: false }
      | { readonly found: true; readonly mnemonic: string }
    try {
      legacyTraceSellerEnc = readEncryptedSeedFile(
        paths.legacyTraceSellerEncryptedSeedPath,
        passphrase
      )
    } catch (error) {
      throw new WalletCustodyError({
        code: "seed_decrypt_failed",
        message: `Failed to decrypt legacy trace-seller wallet seed (${paths.legacyTraceSellerEncryptedSeedPath}): ${formatCustodyErrorDetail(error)}`
      })
    }
    if (legacyTraceSellerEnc.found) {
      return buildSeedMaterialSync(
        legacyTraceSellerEnc.mnemonic,
        "file",
        paths.legacyTraceSellerEncryptedSeedPath,
        false
      )
    }

    const legacyFile = readPlaintextSeedFile(paths.legacyTraceSellerSeedPath)
    if (legacyFile) {
      return buildSeedMaterialSync(legacyFile, "file", paths.legacyTraceSellerSeedPath, false)
    }
  }

  return null
}

export function hasInitializedWalletSeedSync(options: WalletCustodyOptions = {}): boolean {
  const env = options.env ?? process.env
  const paths = resolveWalletPaths(options)
  if (env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()) {
    return true
  }
  if (fs.existsSync(paths.encryptedSeedPath) || fs.existsSync(paths.legacyPlaintextSeedPath)) {
    return true
  }
  if (!isIsolatedDirectory(options)) {
    if (
      fs.existsSync(paths.legacyTraceSellerEncryptedSeedPath) ||
      fs.existsSync(paths.legacyTraceSellerSeedPath)
    ) {
      return true
    }
  }
  if (shouldUseMacKeychain(options)) {
    if (readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT)) {
      return true
    }
    if (!isIsolatedDirectory(options)) {
      if (readMacKeychainSecret(SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT)) {
        return true
      }
      if (
        readMacKeychainSecret(
          LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE,
          LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT
        )
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Load an existing wallet seed or generate and persist a fresh 12-word BIP-39 mnemonic.
 * Never writes plaintext `seed.mnemonic`; persists to macOS Keychain (via stdin) or
 * AES-256-GCM `seed-v1.enc` (`0600`).
 */
export function loadOrCreateWalletSeed(
  options: WalletCustodyOptions = {}
): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
  return Effect.gen(function* () {
    const existing = yield* readExistingWalletSeed(options)
    if (existing !== null) {
      return existing
    }

    const paths = resolveWalletPaths(options)
    const passphrase = resolvePassphrase(options)
    const mnemonic = generateBip39Mnemonic12()
    const useKeychain = shouldUseMacKeychain(options)
    const dpapi = resolveDpapiProvider(options)

    let storageBackend: "keychain" | "dpapi" | "file" = "file"
    if (
      useKeychain &&
      writeMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT, mnemonic)
    ) {
      storageBackend = "keychain"
      fs.mkdirSync(paths.walletDir, { recursive: true, mode: 0o700 })
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
    } else if (dpapi) {
      yield* Effect.try({
        try: () => writeDpapiSeedFile(paths.encryptedSeedPath, mnemonic, dpapi),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist DPAPI-protected wallet seed: ${formatCustodyErrorDetail(error)}`
          })
      })
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
      storageBackend = "dpapi"
    } else {
      yield* Effect.try({
        try: () => writeEncryptedSeedFile(paths.encryptedSeedPath, mnemonic, passphrase),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist encrypted wallet seed file: ${formatCustodyErrorDetail(error)}`
          })
      })
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
      storageBackend = "file"
    }

    return yield* buildSeedMaterial(mnemonic, storageBackend, paths.encryptedSeedPath, true)
  })
}

/**
 * Import a user-supplied 12- or 24-word BIP-39 mnemonic.
 * Refuses to overwrite an already-initialized wallet unless `force: true`.
 * Never writes plaintext `seed.mnemonic` and removes any stale plaintext file once persisted.
 */
export function importWalletSeed(
  mnemonic: string,
  options: WalletCustodyOptions & { readonly force?: boolean | undefined } = {}
): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
  return Effect.gen(function* () {
    const normalized = normalizeMnemonicPhrase(mnemonic)
    if (!validateBip39Mnemonic(normalized)) {
      return yield* Effect.fail(
        new WalletCustodyError({
          code: "invalid_mnemonic",
          message: "Invalid BIP-39 mnemonic. Enter 12 or 24 valid English BIP-39 words."
        })
      )
    }

    const existing = yield* readExistingWalletSeed(options)
    if (existing !== null && !options.force) {
      return yield* Effect.fail(
        new WalletCustodyError({
          code: "wallet_already_exists",
          message:
            "A wallet is already initialized. Pass force=true only after backing up your existing recovery phrase."
        })
      )
    }

    const paths = resolveWalletPaths(options)
    const passphrase = resolvePassphrase(options)
    const useKeychain = shouldUseMacKeychain(options)
    const dpapi = resolveDpapiProvider(options)
    let storageBackend: "keychain" | "dpapi" | "file" = "file"

    if (
      useKeychain &&
      writeMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT, normalized)
    ) {
      storageBackend = "keychain"
      fs.mkdirSync(paths.walletDir, { recursive: true, mode: 0o700 })
      // Keep storage consistent: remove stale plaintext and encrypted fallback files once Keychain holds the new seed.
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
      removeFileIfPresent(paths.encryptedSeedPath)
    } else if (dpapi) {
      yield* Effect.try({
        try: () => writeDpapiSeedFile(paths.encryptedSeedPath, normalized, dpapi),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist imported DPAPI wallet seed: ${formatCustodyErrorDetail(error)}`
          })
      })
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
      storageBackend = "dpapi"
    } else {
      yield* Effect.try({
        try: () => writeEncryptedSeedFile(paths.encryptedSeedPath, normalized, passphrase),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist imported encrypted seed: ${formatCustodyErrorDetail(error)}`
          })
      })
      removeFileIfPresent(paths.legacyPlaintextSeedPath)
      storageBackend = "file"
    }

    return yield* buildSeedMaterial(normalized, storageBackend, paths.encryptedSeedPath, true)
  })
}
