// Firm reason: 6 (Cross-platform Desktop wallet seed custody backed by DesktopLocalKeyManager safeStorage + HKDF-SHA256 #14553).
import os from "node:os"
import path from "node:path"
import { Effect, type Layer } from "effect"
import {
  makeEncryptedFileSeedCustodyLayer,
  type SeedCustody,
  WalletSeedCustodyError
} from "@openagentsinc/wallet"
import type { DesktopLocalKeyManager } from "../localEncryptionKeyManager.ts"

export const WALLET_SEED_STORE_NAME = "oa.wallet-seed.v1" as const

export function defaultDesktopWalletSeedPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".config", "openagents", "wallet-seed.enc")
}

export interface DesktopWalletCustodyOptions {
  readonly keyManager: Pick<DesktopLocalKeyManager, "deriveStoreKey" | "isDisposed">
  readonly filePath?: string | undefined
  readonly homeDir?: string | undefined
  /**
   * Optional read-only legacy macOS Keychain fallback (`com.openagents.app.spark` / `seed-v1`)
   * so existing macOS users keep access to seeds stored in Eras 7–8 without overwriting.
   */
  readonly legacyMacKeychainFallback?: (() => Promise<string | null>) | undefined
}

/**
 * Cross-platform Desktop `SeedCustody` layer (macOS, Linux, Windows).
 *
 * Uses `DesktopLocalKeyManager` (Electron `safeStorage` -> Keychain / libsecret / DPAPI,
 * with `scryptSync` headless fallback) to derive a domain-separated 32-byte HKDF subkey
 * (`oa.wallet-seed.v1`) and wraps BIP-39 entropy in an atomic `0600` AES-256-GCM envelope.
 * Strict read/add-only contract: never overwrites an existing seed.
 */
export function makeDesktopWalletCustodyLayer(
  options: DesktopWalletCustodyOptions
): Layer.Layer<SeedCustody> {
  const filePath = options.filePath ?? defaultDesktopWalletSeedPath(options.homeDir)
  return makeEncryptedFileSeedCustodyLayer({
    filePath,
    deriveKey: () =>
      Effect.try({
        try: () => {
          if (options.keyManager.isDisposed()) {
            throw new Error("DesktopLocalKeyManager has been disposed")
          }
          return options.keyManager.deriveStoreKey(WALLET_SEED_STORE_NAME)
        },
        catch: (err) =>
          new WalletSeedCustodyError({
            status: "locked",
            statusCode: 3,
            message: err instanceof Error ? err.message : String(err)
          })
      }),
    ...(options.legacyMacKeychainFallback
      ? {
          legacyFallback: () =>
            Effect.tryPromise({
              try: () => options.legacyMacKeychainFallback!(),
              catch: (err) =>
                new WalletSeedCustodyError({
                  status: "unavailable",
                  statusCode: 5,
                  message: err instanceof Error ? err.message : String(err)
                })
            })
        }
      : {})
  })
}
