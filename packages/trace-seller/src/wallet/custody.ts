import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  openMnemonicEnvelope,
  readMacKeychainSecret,
  sealMnemonicEnvelope,
  SPARK_KEYCHAIN_ACCOUNT,
  SPARK_KEYCHAIN_SERVICE,
  WALLET_KEYCHAIN_ACCOUNT,
  WALLET_KEYCHAIN_SERVICE,
  writeMacKeychainSecret,
  type EncryptedSeedEnvelopeV1
} from "@openagentsinc/wallet/custody.ts"
import { Context, Effect, Layer } from "effect"
import { TraceSellerSeedCustodyError } from "../errors.ts"
import {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  normalizeMnemonicPhrase,
  validateBip39Mnemonic,
  type Nip06AgentIdentity
} from "./bip39Nip06.ts"

export {
  openMnemonicEnvelope,
  sealMnemonicEnvelope,
  SPARK_KEYCHAIN_ACCOUNT,
  SPARK_KEYCHAIN_SERVICE,
  type EncryptedSeedEnvelopeV1
}

export interface SeedCustodyShape {
  readonly hasExistingSeed: () => Effect.Effect<boolean, TraceSellerSeedCustodyError>
  readonly getOrCreateMnemonic: () => Effect.Effect<string, TraceSellerSeedCustodyError>
  readonly getAgentIdentity: () => Effect.Effect<Nip06AgentIdentity, TraceSellerSeedCustodyError>
}

export class SeedCustody extends Context.Service<SeedCustody, SeedCustodyShape>()(
  "@openagentsinc/trace-seller/SeedCustody"
) {}

export interface DiskSeedCustodyOptions {
  readonly traceSellerDir: string
  readonly passphrase?: string | undefined
  readonly useMacKeychain?: boolean | undefined
}

const tryReadMacKeychainSeed = (): string | null => {
  const slots: ReadonlyArray<readonly [string, string]> = [
    [WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT],
    [SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT]
  ]
  for (const [svc, acct] of slots) {
    const raw = readMacKeychainSecret(svc, acct)
    if (!raw) continue
    const normalized = normalizeMnemonicPhrase(raw)
    if (validateBip39Mnemonic(normalized)) return normalized
  }
  return null
}

const tryAddMacKeychainSeed = (mnemonic: string): boolean =>
  writeMacKeychainSecret(WALLET_KEYCHAIN_SERVICE, WALLET_KEYCHAIN_ACCOUNT, mnemonic) ||
  writeMacKeychainSecret(SPARK_KEYCHAIN_SERVICE, SPARK_KEYCHAIN_ACCOUNT, mnemonic)

export const makeDiskSeedCustodyLayer = (
  options: DiskSeedCustodyOptions
): Layer.Layer<SeedCustody> =>
  Layer.sync(SeedCustody, () => {
    const encFilePath = path.join(options.traceSellerDir, "wallet-seed.enc")
    const passphrase = options.passphrase ?? process.env["OA_WALLET_PASSPHRASE"]
    const defaultGlobalDir = path.resolve(os.homedir(), ".openagents", "trace-seller")
    const useKeychain =
      options.useMacKeychain !== undefined
        ? options.useMacKeychain
        : process.platform === "darwin" &&
          process.env["OA_TRACE_SELLER_NO_KEYCHAIN"] !== "1" &&
          path.resolve(options.traceSellerDir) === defaultGlobalDir

    const readExistingAsync = async (): Promise<string | null> => {
      if (useKeychain) {
        const fromKc = tryReadMacKeychainSeed()
        if (fromKc) return fromKc
      }
      let raw: string
      try {
        raw = await fsp.readFile(encFilePath, "utf8")
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code === "ENOENT") return null
        throw err
      }
      const parsed = JSON.parse(raw) as EncryptedSeedEnvelopeV1
      return openMnemonicEnvelope(parsed, passphrase)
    }

    const loadOrCreateAsync = async (): Promise<string> => {
      const existing = await readExistingAsync()
      if (existing) return existing

      const fresh = generateBip39Mnemonic12()
      if (useKeychain && tryAddMacKeychainSeed(fresh)) {
        return fresh
      }
      await fsp.mkdir(options.traceSellerDir, { recursive: true, mode: 0o700 })
      const env = sealMnemonicEnvelope(fresh, passphrase)
      try {
        await fsp.writeFile(encFilePath, `${JSON.stringify(env, null, 2)}\n`, {
          encoding: "utf8",
          mode: 0o600,
          flag: "wx"
        })
        return fresh
      } catch (writeErr) {
        const raced = await readExistingAsync()
        if (raced) return raced
        throw writeErr
      }
    }

    return {
      hasExistingSeed: Effect.fn("SeedCustody.hasExistingSeed")(function* () {
        return yield* Effect.tryPromise({
          try: async () => {
            if (useKeychain && tryReadMacKeychainSeed()) return true
            try {
              await fsp.access(encFilePath)
              return true
            } catch {
              return false
            }
          },
          catch: (err) =>
            new TraceSellerSeedCustodyError({
              code: "custody_probe_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        })
      }),

      getOrCreateMnemonic: Effect.fn("SeedCustody.getOrCreateMnemonic")(function* () {
        return yield* Effect.tryPromise({
          try: loadOrCreateAsync,
          catch: (err) =>
            new TraceSellerSeedCustodyError({
              code: "custody_load_or_create_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        })
      }),

      getAgentIdentity: Effect.fn("SeedCustody.getAgentIdentity")(function* () {
        const mnemonic = yield* Effect.tryPromise({
          try: loadOrCreateAsync,
          catch: (err) =>
            new TraceSellerSeedCustodyError({
              code: "custody_identity_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        })
        return deriveNip06AgentIdentity(mnemonic, 0)
      })
    }
  })

export const makeInMemorySeedCustodyLayer = (
  initialMnemonic?: string
): Layer.Layer<SeedCustody> =>
  Layer.sync(SeedCustody, () => {
    let stored: string | null = initialMnemonic ? normalizeMnemonicPhrase(initialMnemonic) : null
    if (stored !== null && !validateBip39Mnemonic(stored)) {
      throw new Error("Invalid initialMnemonic passed to makeInMemorySeedCustodyLayer.")
    }
    return {
      hasExistingSeed: () => Effect.succeed(stored !== null),
      getOrCreateMnemonic: () =>
        Effect.sync(() => {
          if (!stored) {
            stored = generateBip39Mnemonic12()
          }
          return stored
        }),
      getAgentIdentity: () =>
        Effect.sync(() => {
          if (!stored) {
            stored = generateBip39Mnemonic12()
          }
          return deriveNip06AgentIdentity(stored, 0)
        })
    }
  })
