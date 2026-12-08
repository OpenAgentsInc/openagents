import crypto from "node:crypto"
import { Context, Effect, FileSystem, Layer, Option, Path, Redacted } from "effect"
import { WalletSeedCustodyError } from "./errors.ts"
import {
  NodePersistenceLayer,
  provideOptionalEnvConfig,
  sparkMnemonicConfig
} from "./persistence.ts"
import type { WalletNetwork } from "./schema.ts"

export interface SeedCustodyShape {
  /**
   * Returns the BIP-39 mnemonic strictly in memory for SDK initialization.
   * Callers MUST NEVER log, serialize, or pass mnemonics into Coax or JS UI.
   */
  readonly loadMnemonic: () => Effect.Effect<string, WalletSeedCustodyError>
  /**
   * Stores a mnemonic ONLY if none currently exists (read/add-only contract).
   * Returns `false` if a seed already exists.
   */
  readonly storeMnemonicIfMissing: (
    mnemonic: string
  ) => Effect.Effect<boolean, WalletSeedCustodyError>
  /**
   * Non-secret availability probe matching `wallet-balance-policy.coax` status codes.
   */
  readonly checkStatus: () => Effect.Effect<
    "ok" | "missing" | "locked" | "unreadable" | "unavailable"
  >
}

export class SeedCustody extends Context.Service<SeedCustody, SeedCustodyShape>()(
  "@openagentsinc/wallet/SeedCustody"
) {}

const isPlausibleMnemonic = (raw: string): boolean => {
  const words = raw.trim().split(/\s+/).filter(Boolean)
  return words.length === 12 || words.length === 24
}

/**
 * Valid 12-word BIP-39 test mnemonics for non-mainnet `--ephemeral` runs.
 * Strictly refused on `bitcoin` mainnet.
 */
const REGTEST_EPHEMERAL_SEEDS: ReadonlyArray<string> = [
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
  "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong"
]

export const makeInMemorySeedCustodyLayer = (
  initialMnemonic?: string | undefined
): Layer.Layer<SeedCustody> =>
  Layer.succeed(
    SeedCustody,
    (() => {
      let current = initialMnemonic?.trim() ?? ""
      return {
        loadMnemonic: () =>
          Effect.suspend(() => {
            if (current.length === 0) {
              return Effect.fail(
                new WalletSeedCustodyError({
                  status: "missing",
                  statusCode: 2,
                  message: "No wallet seed stored in custody."
                })
              )
            }
            if (!isPlausibleMnemonic(current)) {
              return Effect.fail(
                new WalletSeedCustodyError({
                  status: "unreadable",
                  statusCode: 4,
                  message: "Stored wallet seed is malformed."
                })
              )
            }
            return Effect.succeed(current)
          }),
        storeMnemonicIfMissing: (mnemonic) =>
          Effect.suspend(() => {
            const trimmed = mnemonic.trim()
            if (!isPlausibleMnemonic(trimmed)) {
              return Effect.fail(
                new WalletSeedCustodyError({
                  status: "unreadable",
                  statusCode: 4,
                  message: "Refusing to store non-BIP39 mnemonic."
                })
              )
            }
            if (current.length > 0) return Effect.succeed(false)
            current = trimmed
            return Effect.succeed(true)
          }),
        checkStatus: () =>
          Effect.sync(() => {
            if (current.length === 0) return "missing" as const
            return isPlausibleMnemonic(current) ? ("ok" as const) : ("unreadable" as const)
          })
      }
    })()
  )

export interface EnvSeedCustodyOptions {
  readonly network: WalletNetwork
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly allowEphemeral?: boolean | undefined
}

const readConfiguredMnemonic = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<Option.Option<Redacted.Redacted<string>>> =>
  provideOptionalEnvConfig(
    Effect.gen(function* () {
      return yield* sparkMnemonicConfig
    }).pipe(
      Effect.catch((err) =>
        Effect.logDebug("wallet.custody.readConfiguredMnemonic failed", err).pipe(
          Effect.as(Option.none<Redacted.Redacted<string>>())
        )
      )
    ),
    env
  )

/**
 * Headless Pylon / Cloud custody reading `OA_SPARK_MNEMONIC` strictly in memory
 * via Effect `Config.Redacted`. Refuses `--ephemeral` on `bitcoin` mainnet.
 */
export const makeEnvSeedCustodyLayer = (
  options: EnvSeedCustodyOptions
): Layer.Layer<SeedCustody> =>
  Layer.succeed(SeedCustody, {
    loadMnemonic: () =>
      Effect.gen(function* () {
        const configured = yield* readConfiguredMnemonic(options.env)
        if (Option.isSome(configured)) {
          const raw = Redacted.value(configured.value)
          if (!isPlausibleMnemonic(raw)) {
            return yield* Effect.fail(
              new WalletSeedCustodyError({
                status: "unreadable",
                statusCode: 4,
                message: "OA_SPARK_MNEMONIC must contain 12 or 24 BIP-39 words."
              })
            )
          }
          return raw
        }
        if (options.allowEphemeral) {
          if (options.network === "bitcoin") {
            return yield* Effect.fail(
              new WalletSeedCustodyError({
                status: "unavailable",
                statusCode: 5,
                message: "--ephemeral seed is strictly refused on bitcoin mainnet."
              })
            )
          }
          const idx = crypto.randomInt(0, REGTEST_EPHEMERAL_SEEDS.length)
          return REGTEST_EPHEMERAL_SEEDS[idx]!
        }
        return yield* Effect.fail(
          new WalletSeedCustodyError({
            status: "missing",
            statusCode: 2,
            message: "OA_SPARK_MNEMONIC is not set."
          })
        )
      }),
    storeMnemonicIfMissing: () =>
      Effect.fail(
        new WalletSeedCustodyError({
          status: "unavailable",
          statusCode: 5,
          message: "EnvSeedCustody is read-only; manage OA_SPARK_MNEMONIC via secret manager."
        })
      ),
    checkStatus: () =>
      Effect.gen(function* () {
        const configured = yield* readConfiguredMnemonic(options.env)
        if (Option.isSome(configured)) {
          return isPlausibleMnemonic(Redacted.value(configured.value))
            ? ("ok" as const)
            : ("unreadable" as const)
        }
        if (options.allowEphemeral && options.network !== "bitcoin") {
          return "ok" as const
        }
        return "missing" as const
      })
  })

export interface EncryptedFileSeedCustodyOptions {
  /** Absolute path to the mode-0600 encrypted seed envelope (e.g. `~/.config/openagents/wallet-seed.enc`). */
  readonly filePath: string
  /** 32-byte symmetric wrapping key (derived from DesktopLocalKeyManager HKDF subkey `oa.wallet-seed.v1`). */
  readonly deriveKey: () => Effect.Effect<Uint8Array, WalletSeedCustodyError>
  /** Optional read-only legacy fallback (e.g. macOS Keychain `com.openagents.app.spark` / `seed-v1`). */
  readonly legacyFallback?: (() => Effect.Effect<string | null, WalletSeedCustodyError>) | undefined
  /** Optional persistence layer override (defaults to `NodePersistenceLayer`; tests may pass `makeMemoryFileSystem().layer`). */
  readonly persistenceLayer?: Layer.Layer<FileSystem.FileSystem | Path.Path> | undefined
}

const ENVELOPE_VERSION = 1
const AAD = Buffer.from("openagents.wallet-seed.v1", "utf8")

/**
 * Pure Effect `FileSystem` + `Path` AES-256-GCM encrypted file custody (read/add-only —
 * never overwrites an existing seed).
 */
export const makeEncryptedFileSeedCustodyEffectLayer = (
  options: Omit<EncryptedFileSeedCustodyOptions, "persistenceLayer">
): Layer.Layer<SeedCustody, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    SeedCustody,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const pathService = yield* Path.Path

      const writeAtomic0600 = (
        filePath: string,
        data: Uint8Array
      ): Effect.Effect<void, WalletSeedCustodyError> =>
        Effect.gen(function* () {
          const dir = pathService.dirname(filePath)
          yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 })
          if (process.platform !== "win32") {
            yield* fs.chmod(dir, 0o700).pipe(
              Effect.catch((err) =>
                Effect.logDebug("wallet.custody.chmod dir best-effort failed", err)
              )
            )
          }
          const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
          yield* fs.writeFile(tmp, data, { mode: 0o600 })
          if (process.platform !== "win32") {
            yield* fs.chmod(tmp, 0o600).pipe(
              Effect.catch((err) =>
                Effect.logDebug("wallet.custody.chmod tmp best-effort failed", err)
              )
            )
          }
          yield* fs.rename(tmp, filePath)
        }).pipe(
          Effect.mapError(
            (err) =>
              new WalletSeedCustodyError({
                status: "unavailable",
                statusCode: 5,
                message: `Failed to store encrypted seed: ${err instanceof Error ? err.message : String(err)}`
              })
          )
        )

      const fileExists = (filePath: string): Effect.Effect<boolean> =>
        fs.exists(filePath).pipe(
          Effect.catch((err) =>
            Effect.logDebug("wallet.custody.exists failed", err).pipe(Effect.as(false))
          )
        )

      return {
        loadMnemonic: () =>
          Effect.gen(function* () {
            const exists = yield* fileExists(options.filePath)
            if (!exists) {
              if (options.legacyFallback) {
                const legacy = yield* options.legacyFallback()
                if (legacy && isPlausibleMnemonic(legacy)) {
                  return legacy.trim()
                }
              }
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "missing",
                  statusCode: 2,
                  message: "No encrypted wallet seed file exists."
                })
              )
            }
            const key = yield* options.deriveKey()
            if (key.byteLength !== 32) {
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "unavailable",
                  statusCode: 5,
                  message: "Seed wrapping key must be 32 bytes."
                })
              )
            }
            const raw = yield* fs.readFile(options.filePath).pipe(
              Effect.mapError(
                () =>
                  new WalletSeedCustodyError({
                    status: "unavailable",
                    statusCode: 5,
                    message: "Unable to read encrypted wallet seed file."
                  })
              )
            )
            // Format: [1B version][12B iv][16B authTag][ciphertext...]
            if (raw.byteLength < 1 + 12 + 16 + 1 || raw[0] !== ENVELOPE_VERSION) {
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "unreadable",
                  statusCode: 4,
                  message: "Encrypted wallet seed envelope is corrupted."
                })
              )
            }
            const iv = raw.subarray(1, 13)
            const tag = raw.subarray(13, 29)
            const ciphertext = raw.subarray(29)
            const plaintext = yield* Effect.try({
              try: () => {
                const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
                decipher.setAAD(AAD)
                decipher.setAuthTag(tag)
                return Buffer.concat([decipher.update(ciphertext), decipher.final()])
                  .toString("utf8")
                  .trim()
              },
              catch: () =>
                new WalletSeedCustodyError({
                  status: "locked",
                  statusCode: 3,
                  message: "Failed to decrypt wallet seed (keychain locked or wrong key)."
                })
            })
            if (!isPlausibleMnemonic(plaintext)) {
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "unreadable",
                  statusCode: 4,
                  message: "Decrypted wallet seed is not a valid BIP-39 mnemonic."
                })
              )
            }
            return plaintext
          }),

        storeMnemonicIfMissing: (mnemonic) =>
          Effect.gen(function* () {
            const trimmed = mnemonic.trim()
            if (!isPlausibleMnemonic(trimmed)) {
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "unreadable",
                  statusCode: 4,
                  message: "Refusing to store invalid BIP-39 mnemonic."
                })
              )
            }
            // Strict read/add-only contract: never overwrite an existing seed file.
            if (yield* fileExists(options.filePath)) {
              return false
            }
            const key = yield* options.deriveKey()
            if (key.byteLength !== 32) {
              return yield* Effect.fail(
                new WalletSeedCustodyError({
                  status: "unavailable",
                  statusCode: 5,
                  message: "Seed wrapping key must be 32 bytes."
                })
              )
            }
            const envelope = yield* Effect.try({
              try: () => {
                const iv = crypto.randomBytes(12)
                const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
                cipher.setAAD(AAD)
                const enc = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()])
                const tag = cipher.getAuthTag()
                return Uint8Array.from(Buffer.concat([Buffer.from([ENVELOPE_VERSION]), iv, tag, enc]))
              },
              catch: (err) =>
                new WalletSeedCustodyError({
                  status: "unavailable",
                  statusCode: 5,
                  message: `Failed to encrypt wallet seed: ${err instanceof Error ? err.message : String(err)}`
                })
            })
            yield* writeAtomic0600(options.filePath, envelope)
            return true
          }),

        checkStatus: () =>
          Effect.gen(function* () {
            if (yield* fileExists(options.filePath)) {
              return "ok" as const
            }
            if (!options.legacyFallback) {
              return "missing" as const
            }
            const res = yield* Effect.result(
              Effect.map(options.legacyFallback(), (v) =>
                v && isPlausibleMnemonic(v) ? ("ok" as const) : ("missing" as const)
              )
            )
            if (res._tag === "Failure") return res.failure.status
            return res.success
          })
      }
    })
  )

/**
 * Cross-platform AES-256-GCM encrypted file custody (read/add-only — never overwrites an existing seed).
 * Pairs with Electron Desktop's `DesktopLocalKeyManager` (`safeStorage` + HKDF-SHA256) on
 * macOS, Linux, and Windows.
 */
export const makeEncryptedFileSeedCustodyLayer = (
  options: EncryptedFileSeedCustodyOptions
): Layer.Layer<SeedCustody> =>
  makeEncryptedFileSeedCustodyEffectLayer(options).pipe(
    Layer.provide(options.persistenceLayer ?? NodePersistenceLayer)
  )
