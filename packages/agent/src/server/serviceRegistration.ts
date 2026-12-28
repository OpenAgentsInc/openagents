/**
 * Lightweight `0o600` `service.json` path & registration reader/writer (`#14808`, `#15119`).
 *
 * Kept free of `ServerFetch` / `ServerProcess` / route graph imports so thin clients
 * (`ServerConnection`, OpenTUI cold start) never parse daemon route modules unless an
 * in-process server is explicitly started.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Schema from "effect/Schema"
import { readAgentEnvString } from "../agentEnvConfig.ts"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"

export const SERVICE_SCHEMA_VERSION = 1 as const

export interface ServiceRegistration {
  readonly schemaVersion: number
  readonly id: string
  readonly version: string
  readonly host: string
  readonly port: number
  readonly url: string
  readonly pid: number
  readonly token: string
  readonly startedAt: string
}

export const ServiceRegistrationSchema = Schema.Struct({
  schemaVersion: Schema.Int,
  id: Schema.String,
  version: Schema.String,
  host: Schema.String,
  port: Schema.Int,
  url: Schema.String,
  pid: Schema.Int,
  token: Schema.String,
  startedAt: Schema.String
})

const ServiceRegistrationJson = Schema.fromJsonString(ServiceRegistrationSchema)
const decodeServiceRegistrationOption = Schema.decodeUnknownOption(ServiceRegistrationJson)

export function resolveDefaultPsionicServiceDir(homeDir: string = os.homedir()): string {
  const envDir = readAgentEnvString("PSIONIC_CONFIG_DIR")
  if (envDir && envDir.length > 0) {
    return path.resolve(envDir)
  }
  return path.join(homeDir, ".openagents", "psionic-code")
}

export function resolveServiceFilePath(options?: {
  readonly serviceFile?: string | undefined
  readonly serviceDir?: string | undefined
  readonly homeDir?: string | undefined
}): string {
  if (options?.serviceFile && options.serviceFile.trim().length > 0) {
    return path.resolve(options.serviceFile.trim())
  }
  const envFile = readAgentEnvString("PSIONIC_SERVICE_FILE")
  if (envFile && envFile.length > 0) {
    return path.resolve(envFile)
  }
  const dir = options?.serviceDir
    ? path.resolve(options.serviceDir)
    : resolveDefaultPsionicServiceDir(options?.homeDir)
  return path.join(dir, "service.json")
}

export function readServiceRegistrationSync(
  serviceFilePath: string = resolveServiceFilePath()
): ServiceRegistration | undefined {
  try {
    const raw = fs.readFileSync(serviceFilePath, "utf8")
    const decoded = decodeServiceRegistrationOption(raw)
    if (decoded._tag === "None") return undefined
    const value = decoded.value
    if (!isStrictLoopbackUrl(value.url) || value.token.trim().length === 0) {
      return undefined
    }
    return value
  } catch {
    return undefined
  }
}

export function writeServiceRegistrationAtomicSync(
  serviceFilePath: string,
  registration: ServiceRegistration
): string {
  if (!isStrictLoopbackUrl(registration.url)) {
    throw new Error(`Refusing to write non-loopback service.json URL: ${registration.url}`)
  }
  const resolvedFile = path.resolve(serviceFilePath)
  const dir = path.dirname(resolvedFile)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
  const tmpPath = `${resolvedFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(registration, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  try {
    fs.chmodSync(tmpPath, 0o600)
  } catch {
    // Ignore
  }
  fs.renameSync(tmpPath, resolvedFile)
  try {
    fs.chmodSync(resolvedFile, 0o600)
  } catch {
    // Ignore
  }
  return resolvedFile
}
