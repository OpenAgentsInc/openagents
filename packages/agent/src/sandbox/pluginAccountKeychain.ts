/**
 * Stdin-Only OS Keychain Secret Store & `0o600` AES-256-GCM Encrypted Fallback (`PLG-02`, `#14929`).
 *
 * Extracted from `pluginAccountBroker.ts` to keep every sandbox module comfortably `< 1,500` LOC
 * while guaranteeing `0` secret bytes ever appear in `argv` or `ps eww`.
 */
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { isValidPluginId } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export const KEYCHAIN_SERVICE_PREFIX = "com.openagents.psionic.plugin." as const

export class PluginAccountBrokerError extends Schema.TaggedError<PluginAccountBrokerError>()(
  "PluginAccountBrokerError",
  {
    code: Schema.Literals([
      "invalid_plugin_id",
      "invalid_profile_id",
      "keychain_command_failed",
      "secret_not_found",
      "host_not_granted",
      "unknown_account_profile",
      "broker_disposed"
    ]),
    pluginId: Schema.optionalKey(Schema.String),
    profileId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export type KeychainStorageBackend = "macos_security_stdin" | "linux_secret_tool" | "encrypted_file"

export interface SpawnStdinCommandResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export type SpawnStdinCommandFn = (
  executable: string,
  argv: ReadonlyArray<string>,
  stdinPayload: Uint8Array
) => Effect.Effect<SpawnStdinCommandResult, PluginAccountBrokerError>

export const defaultSpawnStdinCommand: SpawnStdinCommandFn = (executable, argv, stdinPayload) =>
  Effect.callback<SpawnStdinCommandResult, PluginAccountBrokerError>((resume) => {
    const child = spawn(executable, [...argv], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    const stdoutChunks: Array<Buffer> = []
    const stderrChunks: Array<Buffer> = []
    let settled = false

    const finish = (
      result: Effect.Effect<SpawnStdinCommandResult, PluginAccountBrokerError>
    ): void => {
      if (settled) return
      settled = true
      resume(result)
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.on("error", (err) => {
      finish(
        Effect.fail(
          new PluginAccountBrokerError({
            code: "keychain_command_failed",
            message: `Failed to spawn keychain helper '${executable}': ${err.message}`
          })
        )
      )
    })
    child.on("close", (code) => {
      finish(
        Effect.succeed({
          exitCode: code ?? 1,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8")
        })
      )
    })

    child.stdin.on("error", (err) => {
      recordNonFatalError("pluginAccountBroker.stdin", err)
    })
    child.stdin.end(Buffer.from(stdinPayload))

    return Effect.sync(() => {
      if (!settled) {
        child.kill("SIGTERM")
      }
    })
  })

function quoteSecurityInteractiveToken(value: string): string {
  const safe = value.replace(/[\r\n\0]/g, "")
  const escaped = safe.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${escaped}"`
}

function validateKeychainIdentifiers(input: {
  readonly pluginId: string
  readonly profileId: string
  readonly slotName: string
}): PluginAccountBrokerError | undefined {
  if (/[\r\n\0]/.test(input.pluginId) || !isValidPluginId(input.pluginId)) {
    return new PluginAccountBrokerError({
      code: "invalid_plugin_id",
      pluginId: input.pluginId,
      message: `Invalid pluginId '${input.pluginId}' (expected <namespace>/<name>).`
    })
  }
  const cleanProfile = input.profileId.trim()
  if (/[\r\n\0]/.test(input.profileId) || !/^[a-z0-9._-]+$/i.test(cleanProfile)) {
    return new PluginAccountBrokerError({
      code: "invalid_profile_id",
      pluginId: input.pluginId,
      profileId: input.profileId,
      message: `Invalid profileId '${input.profileId}'.`
    })
  }
  const cleanSlot = input.slotName.trim()
  if (
    cleanSlot.length === 0 ||
    /[\r\n\0]/.test(input.slotName) ||
    !/^[A-Za-z0-9._:-]+$/.test(cleanSlot)
  ) {
    return new PluginAccountBrokerError({
      code: "invalid_profile_id",
      pluginId: input.pluginId,
      profileId: input.profileId,
      message: `Invalid keychain slotName '${input.slotName}'.`
    })
  }
  return undefined
}

interface EncryptedSecretRecord {
  readonly ivHex: string
  readonly tagHex: string
  readonly ciphertextHex: string
  readonly updatedAtMs: number
}

interface EncryptedSecretsDocument {
  readonly schema: "openagents.plugin.secrets.enc.v1"
  readonly entries: Record<string, EncryptedSecretRecord>
}

async function ensureMasterKeyBytes(fallbackDir: string, explicitKey?: Buffer): Promise<Buffer> {
  await fsp.mkdir(fallbackDir, { recursive: true, mode: 0o700 })
  if (process.platform !== "win32") {
    await fsp.chmod(fallbackDir, 0o700).catch((err) => {
      recordNonFatalError("pluginAccountBroker.chmodDir", err)
      return false
    })
  }
  if (explicitKey && explicitKey.byteLength === 32) {
    return Buffer.from(explicitKey)
  }
  const keyPath = path.join(fallbackDir, "plugin-secrets.master.key")
  try {
    const existingHex = (await fsp.readFile(keyPath, "utf8")).trim()
    if (/^[0-9a-f]{64}$/i.test(existingHex)) {
      return Buffer.from(existingHex, "hex")
    }
  } catch (err) {
    recordNonFatalError("pluginAccountBroker.readMasterKey", err)
  }
  const fresh = crypto.randomBytes(32)
  const tmpKeyPath = `${keyPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  await fsp.writeFile(tmpKeyPath, `${fresh.toString("hex")}\n`, { encoding: "utf8", mode: 0o600 })
  if (process.platform !== "win32") {
    await fsp.chmod(tmpKeyPath, 0o600)
  }
  await fsp.rename(tmpKeyPath, keyPath)
  return fresh
}

async function writeEncryptedFallbackSecret(input: {
  readonly fallbackDir: string
  readonly masterKey?: Buffer | undefined
  readonly entryKey: string
  readonly secretValue: string
}): Promise<void> {
  const keyBytes = await ensureMasterKeyBytes(input.fallbackDir, input.masterKey)
  const storePath = path.join(input.fallbackDir, "plugin-secrets.v1.enc")
  let existingEntries: Record<string, EncryptedSecretRecord> = {}
  try {
    const raw = await fsp.readFile(storePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<EncryptedSecretsDocument>
    if (parsed.entries && typeof parsed.entries === "object") {
      existingEntries = { ...parsed.entries }
    }
  } catch (err) {
    recordNonFatalError("pluginAccountBroker.readEncStore", err)
  }

  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBytes, iv)
  const plaintextBuf = Buffer.from(input.secretValue, "utf8")
  const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()])
  const tag = cipher.getAuthTag()
  plaintextBuf.fill(0)
  keyBytes.fill(0)

  existingEntries[input.entryKey] = {
    ivHex: iv.toString("hex"),
    tagHex: tag.toString("hex"),
    ciphertextHex: ciphertext.toString("hex"),
    updatedAtMs: Date.now()
  }

  const doc: EncryptedSecretsDocument = {
    schema: "openagents.plugin.secrets.enc.v1",
    entries: existingEntries
  }
  const tmpPath = `${storePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  await fsp.writeFile(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  if (process.platform !== "win32") {
    await fsp.chmod(tmpPath, 0o600)
  }
  await fsp.rename(tmpPath, storePath)
}

async function readEncryptedFallbackSecret(input: {
  readonly fallbackDir: string
  readonly masterKey?: Buffer | undefined
  readonly entryKey: string
}): Promise<string | undefined> {
  const storePath = path.join(input.fallbackDir, "plugin-secrets.v1.enc")
  let raw: string
  try {
    raw = await fsp.readFile(storePath, "utf8")
  } catch {
    return undefined
  }
  const parsed = JSON.parse(raw) as Partial<EncryptedSecretsDocument>
  const rec = parsed.entries?.[input.entryKey]
  if (!rec) return undefined
  const keyBytes = await ensureMasterKeyBytes(input.fallbackDir, input.masterKey)
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", keyBytes, Buffer.from(rec.ivHex, "hex"))
    decipher.setAuthTag(Buffer.from(rec.tagHex, "hex"))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(rec.ciphertextHex, "hex")),
      decipher.final()
    ])
    const str = plain.toString("utf8")
    plain.fill(0)
    return str
  } finally {
    keyBytes.fill(0)
  }
}

export interface KeychainSecretOperationOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly preferredBackend?: KeychainStorageBackend | undefined
  readonly fallbackDir?: string | undefined
  readonly fallbackMasterKey?: Buffer | undefined
  readonly spawnStdinCommand?: SpawnStdinCommandFn | undefined
  readonly allowEncryptedFallback?: boolean | undefined
}

function buildKeychainCoordinates(
  pluginId: string,
  profileId: string,
  slotName: string
): { readonly service: string; readonly account: string; readonly entryKey: string } {
  const cleanPlugin = pluginId.trim().toLowerCase()
  const cleanProfile = profileId.trim().toLowerCase()
  const cleanSlot = slotName.trim()
  return {
    service: `${KEYCHAIN_SERVICE_PREFIX}${cleanPlugin}`,
    account: `${cleanProfile}:${cleanSlot}`,
    entryKey: `${cleanPlugin}\0${cleanProfile}\0${cleanSlot}`
  }
}

export const storePluginSecretInKeychainEffect = (
  input: {
    readonly pluginId: string
    readonly profileId: string
    readonly slotName: string
    readonly secretValue: string
  },
  options: KeychainSecretOperationOptions = {}
): Effect.Effect<{ readonly backend: KeychainStorageBackend }, PluginAccountBrokerError> =>
  Effect.gen(function* () {
    const idErr = validateKeychainIdentifiers(input)
    if (idErr) return yield* idErr
    const cleanProfile = input.profileId.trim()

    const coords = buildKeychainCoordinates(input.pluginId, cleanProfile, input.slotName)
    const plat = options.platform ?? process.platform
    const backend: KeychainStorageBackend =
      options.preferredBackend ??
      (plat === "darwin"
        ? "macos_security_stdin"
        : plat === "linux"
          ? "linux_secret_tool"
          : "encrypted_file")
    const runner = options.spawnStdinCommand ?? defaultSpawnStdinCommand
    const fallbackDir =
      options.fallbackDir ?? path.join(os.homedir(), ".openagents", "plugins", "secrets")

    if (backend === "macos_security_stdin") {
      const rawSecretBuf = Buffer.from(input.secretValue, "utf8")
      const secretArg = rawSecretBuf.byteLength > 0 ? `-X ${rawSecretBuf.toString("hex")}` : '-w ""'
      rawSecretBuf.fill(0)
      const stdinLine = `add-generic-password -U -a ${quoteSecurityInteractiveToken(coords.account)} -s ${quoteSecurityInteractiveToken(coords.service)} ${secretArg}\n`
      const stdinBuf = Buffer.from(stdinLine, "utf8")
      const res = yield* Effect.result(runner("/usr/bin/security", ["-i"], stdinBuf))
      stdinBuf.fill(0)
      if (res._tag === "Success" && res.success.exitCode === 0) {
        return { backend: "macos_security_stdin" as const }
      }
      if (options.allowEncryptedFallback === false) {
        const detail =
          res._tag === "Failure"
            ? res.failure.message
            : res.success.stderr.trim() || `exit code ${res.success.exitCode}`
        return yield* new PluginAccountBrokerError({
          code: "keychain_command_failed",
          pluginId: input.pluginId,
          profileId: cleanProfile,
          message: `macOS security -i failed to store secret: ${detail}`
        })
      }
    } else if (backend === "linux_secret_tool") {
      const secretBuf = Buffer.from(input.secretValue, "utf8")
      const res = yield* Effect.result(
        runner(
          "secret-tool",
          [
            "store",
            `--label=Psionic Plugin ${input.pluginId} (${cleanProfile})`,
            "service",
            coords.service,
            "account",
            coords.account
          ],
          secretBuf
        )
      )
      secretBuf.fill(0)
      if (res._tag === "Success" && res.success.exitCode === 0) {
        return { backend: "linux_secret_tool" as const }
      }
      if (options.allowEncryptedFallback === false) {
        const detail =
          res._tag === "Failure"
            ? res.failure.message
            : res.success.stderr.trim() || `exit code ${res.success.exitCode}`
        return yield* new PluginAccountBrokerError({
          code: "keychain_command_failed",
          pluginId: input.pluginId,
          profileId: cleanProfile,
          message: `Linux secret-tool failed to store secret: ${detail}`
        })
      }
    }

    yield* Effect.tryPromise({
      try: () =>
        writeEncryptedFallbackSecret({
          fallbackDir,
          masterKey: options.fallbackMasterKey,
          entryKey: coords.entryKey,
          secretValue: input.secretValue
        }),
      catch: (err) =>
        new PluginAccountBrokerError({
          code: "keychain_command_failed",
          pluginId: input.pluginId,
          profileId: cleanProfile,
          message: `AES-256-GCM fallback secret store failed: ${err instanceof Error ? err.message : String(err)}`
        })
    })
    return { backend: "encrypted_file" as const }
  })

export const readPluginSecretFromKeychainEffect = (
  input: {
    readonly pluginId: string
    readonly profileId: string
    readonly slotName: string
  },
  options: KeychainSecretOperationOptions = {}
): Effect.Effect<string, PluginAccountBrokerError> =>
  Effect.gen(function* () {
    const idErr = validateKeychainIdentifiers(input)
    if (idErr) return yield* idErr
    const cleanProfile = input.profileId.trim()
    const coords = buildKeychainCoordinates(input.pluginId, cleanProfile, input.slotName)
    const plat = options.platform ?? process.platform
    const backend: KeychainStorageBackend =
      options.preferredBackend ??
      (plat === "darwin"
        ? "macos_security_stdin"
        : plat === "linux"
          ? "linux_secret_tool"
          : "encrypted_file")
    const runner = options.spawnStdinCommand ?? defaultSpawnStdinCommand
    const fallbackDir =
      options.fallbackDir ?? path.join(os.homedir(), ".openagents", "plugins", "secrets")

    if (backend === "macos_security_stdin") {
      const cmdBuf = Buffer.from(
        `find-generic-password -a ${quoteSecurityInteractiveToken(coords.account)} -s ${quoteSecurityInteractiveToken(coords.service)} -w\n`,
        "utf8"
      )
      const res = yield* Effect.result(runner("/usr/bin/security", ["-i"], cmdBuf))
      cmdBuf.fill(0)
      if (res._tag === "Success" && res.success.exitCode === 0) {
        const trimmed = res.success.stdout.replace(/\r?\n$/, "")
        if (trimmed.length > 0) {
          return trimmed
        }
      }
    } else if (backend === "linux_secret_tool") {
      const res = yield* Effect.result(
        runner(
          "secret-tool",
          ["lookup", "service", coords.service, "account", coords.account],
          new Uint8Array(0)
        )
      )
      if (res._tag === "Success" && res.success.exitCode === 0) {
        const trimmed = res.success.stdout.replace(/\r?\n$/, "")
        if (trimmed.length > 0) {
          return trimmed
        }
      }
    }

    const fromEnc = yield* Effect.tryPromise({
      try: () =>
        readEncryptedFallbackSecret({
          fallbackDir,
          masterKey: options.fallbackMasterKey,
          entryKey: coords.entryKey
        }),
      catch: (err) =>
        new PluginAccountBrokerError({
          code: "keychain_command_failed",
          pluginId: input.pluginId,
          profileId: cleanProfile,
          message: `Failed reading fallback encrypted secret: ${err instanceof Error ? err.message : String(err)}`
        })
    })
    if (fromEnc !== undefined) {
      return fromEnc
    }

    return yield* new PluginAccountBrokerError({
      code: "secret_not_found",
      pluginId: input.pluginId,
      profileId: cleanProfile,
      message: `No secret stored for plugin '${input.pluginId}' profile '${cleanProfile}' (${input.slotName}).`
    })
  })
