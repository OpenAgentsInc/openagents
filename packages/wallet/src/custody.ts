import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Effect } from "effect"
import {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  validateBip39Mnemonic
} from "./bip39Nip06.ts"
import { WalletCustodyError } from "./errors.ts"

export const WALLET_KEYCHAIN_SERVICE = "openagents.wallet"
export const WALLET_KEYCHAIN_ACCOUNT = "primary-mnemonic"
const LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE = "openagents.trace-seller.wallet"
const LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT = "spark-mnemonic"

export interface WalletPaths {
  readonly walletDir: string
  readonly storageDir: string
  readonly seedPath: string
  readonly statePath: string
  readonly policyPath: string
  readonly legacyTraceSellerSeedPath: string
}

export interface WalletSeedMaterial {
  readonly mnemonic: string
  readonly pubkeyHex: string
  readonly npub: string
  readonly storageBackend: "keychain" | "file" | "env"
  readonly seedPath: string
  readonly newlyCreated: boolean
}

export interface WalletCustodyOptions {
  readonly homeDir?: string | undefined
  readonly walletDir?: string | undefined
  readonly network?: "mainnet" | "regtest" | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly allowKeychain?: boolean | undefined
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

  return {
    walletDir,
    storageDir: path.join(walletDir, `spark-${network}`),
    seedPath: path.join(walletDir, "seed.mnemonic"),
    statePath: path.join(walletDir, "state.json"),
    policyPath: path.join(walletDir, "policy.json"),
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

function shouldUseMacKeychain(options: WalletCustodyOptions): boolean {
  const env = options.env ?? process.env
  if (options.allowKeychain === false) return false
  if (options.walletDir !== undefined || env.OPENAGENTS_WALLET_DIR || env.OA_WALLET_DIR) {
    // Explicit isolated directory (e.g. tests or multi-wallet profiles) uses file custody
    // so it never collides with the user's primary macOS Keychain slot.
    return false
  }
  if (options.homeDir !== undefined && path.resolve(options.homeDir) !== path.resolve(os.homedir())) {
    return false
  }
  if (process.platform !== "darwin") return false
  if (env.OA_WALLET_DISABLE_KEYCHAIN === "1" || env.OA_TRACE_SELLER_DISABLE_KEYCHAIN === "1") {
    return false
  }
  return true
}

function readMacKeychainSecret(service: string, account: string): string | null {
  try {
    const out = execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      { stdio: ["ignore", "pipe", "ignore"], timeout: 3_000 }
    )
    const trimmed = out.toString("utf8").trim()
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

function writeMacKeychainSecret(service: string, account: string, secret: string): boolean {
  try {
    execFileSync(
      "/usr/bin/security",
      ["add-generic-password", "-U", "-s", service, "-a", account, "-w", secret],
      { stdio: ["ignore", "ignore", "ignore"], timeout: 3_000 }
    )
    return true
  } catch {
    return false
  }
}

function readSeedFile(seedPath: string): string | null {
  try {
    const content = fs.readFileSync(seedPath, "utf8").trim()
    return content.length > 0 ? content : null
  } catch {
    return null
  }
}

function writeSeedFile(seedPath: string, mnemonic: string): void {
  const dir = path.dirname(seedPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
  const tmpPath = `${seedPath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${mnemonic.trim()}\n`, { mode: 0o600 })
  fs.renameSync(tmpPath, seedPath)
  try {
    fs.chmodSync(seedPath, 0o600)
  } catch {
    // Ignore
  }
}

function buildSeedMaterial(
  mnemonic: string,
  storageBackend: "keychain" | "file" | "env",
  seedPath: string,
  newlyCreated: boolean
): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
  return Effect.try({
    try: () => {
      const normalized = mnemonic.trim().replace(/\s+/g, " ")
      if (!validateBip39Mnemonic(normalized)) {
        throw new Error("Invalid BIP-39 mnemonic (must be valid 12 or 24 English words with valid checksum).")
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
    },
    catch: (error) =>
      new WalletCustodyError({
        code: "invalid_mnemonic",
        message: error instanceof Error ? error.message : String(error)
      })
  })
}

/**
 * Read an already-initialized wallet seed without creating a new one.
 * Checks:
 *   1. `OPENAGENTS_WALLET_MNEMONIC` / `OA_WALLET_MNEMONIC` env override
 *   2. macOS Keychain (`openagents.wallet`) when enabled
 *   3. `~/.openagents/wallet/seed.mnemonic` (`0600`)
 *   4. Legacy `~/.openagents/trace-seller/wallet/seed.mnemonic` or Keychain fallback (read-only migration)
 */
export function readExistingWalletSeed(
  options: WalletCustodyOptions = {}
): Effect.Effect<WalletSeedMaterial | null, WalletCustodyError> {
  const env = options.env ?? process.env
  const paths = resolveWalletPaths(options)

  const envMnemonic =
    env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()
  if (envMnemonic && envMnemonic.length > 0) {
    return buildSeedMaterial(envMnemonic, "env", paths.seedPath, false)
  }

  const useKeychain = shouldUseMacKeychain(options)
  if (useKeychain) {
    const kc = readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT)
    if (kc) {
      return buildSeedMaterial(kc, "keychain", paths.seedPath, false)
    }
  }

  const fileMnemonic = readSeedFile(paths.seedPath)
  if (fileMnemonic) {
    return buildSeedMaterial(fileMnemonic, "file", paths.seedPath, false)
  }

  // Transparent migration from existing trace-seller wallet if present in default home
  if (!options.walletDir && !env.OPENAGENTS_WALLET_DIR && !env.OA_WALLET_DIR) {
    if (useKeychain) {
      const legacyKc = readMacKeychainSecret(
        LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE,
        LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT
      )
      if (legacyKc) {
        return buildSeedMaterial(legacyKc, "keychain", paths.seedPath, false)
      }
    }
    const legacyFile = readSeedFile(paths.legacyTraceSellerSeedPath)
    if (legacyFile) {
      return buildSeedMaterial(legacyFile, "file", paths.legacyTraceSellerSeedPath, false)
    }
  }

  return Effect.succeed(null)
}

export function hasInitializedWalletSeedSync(options: WalletCustodyOptions = {}): boolean {
  const env = options.env ?? process.env
  const paths = resolveWalletPaths(options)
  if (env.OPENAGENTS_WALLET_MNEMONIC?.trim() || env.OA_WALLET_MNEMONIC?.trim()) {
    return true
  }
  if (fs.existsSync(paths.seedPath)) return true
  if (
    !options.walletDir &&
    !env.OPENAGENTS_WALLET_DIR &&
    !env.OA_WALLET_DIR &&
    fs.existsSync(paths.legacyTraceSellerSeedPath)
  ) {
    return true
  }
  if (shouldUseMacKeychain(options)) {
    if (readMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT)) {
      return true
    }
    if (
      !options.walletDir &&
      readMacKeychainSecret(
        LEGACY_TRACE_SELLER_KEYCHAIN_SERVICE,
        LEGACY_TRACE_SELLER_KEYCHAIN_ACCOUNT
      )
    ) {
      return true
    }
  }
  return false
}

/**
 * Load an existing wallet seed or generate and persist a fresh 12-word BIP-39 mnemonic.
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
    const mnemonic = generateBip39Mnemonic12()
    const useKeychain = shouldUseMacKeychain(options)

    let storageBackend: "keychain" | "file" = "file"
    if (useKeychain && writeMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT, mnemonic)) {
      storageBackend = "keychain"
      // Also ensure walletDir exists with 0700 for state/policy/spark storage
      fs.mkdirSync(paths.walletDir, { recursive: true, mode: 0o700 })
    } else {
      yield* Effect.try({
        try: () => writeSeedFile(paths.seedPath, mnemonic),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist wallet seed file: ${error instanceof Error ? error.message : String(error)}`
          })
      })
      storageBackend = "file"
    }

    return yield* buildSeedMaterial(mnemonic, storageBackend, paths.seedPath, true)
  })
}

/**
 * Import a user-supplied 12- or 24-word BIP-39 mnemonic.
 * Refuses to overwrite an already-initialized wallet unless `force: true`.
 */
export function importWalletSeed(
  mnemonic: string,
  options: WalletCustodyOptions & { readonly force?: boolean | undefined } = {}
): Effect.Effect<WalletSeedMaterial, WalletCustodyError> {
  return Effect.gen(function* () {
    const normalized = mnemonic.trim().replace(/\s+/g, " ")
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
          message: "A wallet is already initialized. Pass force=true only after backing up your existing recovery phrase."
        })
      )
    }

    const paths = resolveWalletPaths(options)
    const useKeychain = shouldUseMacKeychain(options)
    let storageBackend: "keychain" | "file" = "file"

    if (useKeychain && writeMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT, normalized)) {
      storageBackend = "keychain"
      fs.mkdirSync(paths.walletDir, { recursive: true, mode: 0o700 })
      // If a plaintext seed file existed before, keep storage consistent
      if (fs.existsSync(paths.seedPath)) {
        writeSeedFile(paths.seedPath, normalized)
      }
    } else {
      yield* Effect.try({
        try: () => writeSeedFile(paths.seedPath, normalized),
        catch: (error) =>
          new WalletCustodyError({
            code: "seed_write_failed",
            message: `Failed to persist imported seed: ${error instanceof Error ? error.message : String(error)}`
          })
      })
      storageBackend = "file"
    }

    return yield* buildSeedMaterial(normalized, storageBackend, paths.seedPath, true)
  })
}
