import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"
import { TraceSellerSeedCustodyError } from "../errors.ts"
import {
  deriveNip06AgentIdentity,
  generateBip39Mnemonic12,
  normalizeMnemonicPhrase,
  validateBip39Mnemonic,
  type Nip06AgentIdentity
} from "./bip39Nip06.ts"

const execFileAsync = promisify(execFile)

export const SPARK_KEYCHAIN_SERVICE = "com.openagents.app.spark" as const
export const SPARK_KEYCHAIN_ACCOUNT = "seed-v1" as const

export interface EncryptedSeedEnvelopeV1 {
  readonly version: "openagents.wallet-seed-enc.v1"
  readonly kdf: "scrypt"
  readonly saltHex: string
  readonly ivHex: string
  readonly tagHex: string
  readonly ciphertextHex: string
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
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveWrappingKey(salt, passphrase)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from("openagents.wallet-seed-enc.v1", "utf8"))
  const ciphertext = Buffer.concat([cipher.update(mnemonic, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  key.fill(0)
  return {
    version: "openagents.wallet-seed-enc.v1",
    kdf: "scrypt",
    saltHex: salt.toString("hex"),
    ivHex: iv.toString("hex"),
    tagHex: tag.toString("hex"),
    ciphertextHex: ciphertext.toString("hex")
  }
}

export const openMnemonicEnvelope = (
  envelope: EncryptedSeedEnvelopeV1,
  passphrase?: string
): string => {
  if (envelope.version !== "openagents.wallet-seed-enc.v1") {
    throw new Error(`Unsupported encrypted seed envelope version: ${String(envelope.version)}`)
  }
  const salt = Buffer.from(envelope.saltHex, "hex")
  const iv = Buffer.from(envelope.ivHex, "hex")
  const tag = Buffer.from(envelope.tagHex, "hex")
  const ciphertext = Buffer.from(envelope.ciphertextHex, "hex")
  const key = deriveWrappingKey(salt, passphrase)
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAAD(Buffer.from("openagents.wallet-seed-enc.v1", "utf8"))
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

const tryReadMacKeychainSeed = async (): Promise<string | null> => {
  if (process.platform !== "darwin") return null
  try {
    const { stdout } = await execFileAsync(
      "security",
      [
        "find-generic-password",
        "-s",
        SPARK_KEYCHAIN_SERVICE,
        "-a",
        SPARK_KEYCHAIN_ACCOUNT,
        "-w"
      ],
      { encoding: "utf8", timeout: 5_000 }
    )
    const normalized = normalizeMnemonicPhrase(stdout)
    return validateBip39Mnemonic(normalized) ? normalized : null
  } catch {
    return null
  }
}

const tryAddMacKeychainSeed = async (mnemonic: string): Promise<boolean> => {
  if (process.platform !== "darwin") return false
  try {
    await execFileAsync(
      "security",
      [
        "add-generic-password",
        "-s",
        SPARK_KEYCHAIN_SERVICE,
        "-a",
        SPARK_KEYCHAIN_ACCOUNT,
        "-w",
        mnemonic
      ],
      { encoding: "utf8", timeout: 5_000 }
    )
    return true
  } catch {
    return false
  }
}

export const makeDiskSeedCustodyLayer = (
  options: DiskSeedCustodyOptions
): Layer.Layer<SeedCustody> =>
  Layer.sync(SeedCustody, () => {
    const encFilePath = path.join(options.traceSellerDir, "wallet-seed.enc")
    const passphrase = options.passphrase ?? process.env["OA_WALLET_PASSPHRASE"]
    const useKeychain = options.useMacKeychain === true

    const readExistingAsync = async (): Promise<string | null> => {
      if (useKeychain) {
        const fromKc = await tryReadMacKeychainSeed()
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
      if (useKeychain && (await tryAddMacKeychainSeed(fresh))) {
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
            if (useKeychain && (await tryReadMacKeychainSeed())) return true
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
