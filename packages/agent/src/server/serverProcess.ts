/**
 * `ServerProcess` — Loopback HTTP server, `0o600` `service.json` atomic registration
 * under `EffectFlock`, `--standalone` `stdin` EOF lease, credential scrubbing, and
 * `10s` `ShutdownDeadline` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/cli/src/server-process.ts`, MIT).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { EffectFlock, Teardown, withoutParentSpan } from "@openagentsinc/shared/effect"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { NonLoopbackForbiddenError } from "../protocol/errors.ts"
import { resolveSessionCatalogDbPath } from "../psionic-engine/sqlite/index.ts"
import { getAgentProcessEnv, readAgentEnvString } from "../agentEnvConfig.ts"
import { isStrictLoopbackHost, isStrictLoopbackUrl } from "../protocol/loopback.ts"
import { makeWithContext, type ServerFetchHandle, type ServerFetchOptions } from "./fetch.ts"
import { resolveMaxRequestBodyBytes } from "./mobileAttachmentUpload.ts"
import { DEFAULT_SHUTDOWN_DEADLINE_MS } from "./sessionHost.ts"
import {
  attachStdinParentLease,
  stripServerAuthEnv,
  type StdinLikeStream
} from "./standaloneLease.ts"

export const SERVICE_SCHEMA_VERSION = 1 as const
export const DEFAULT_MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024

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

export const writeServiceRegistrationLocked = (
  serviceFilePath: string,
  registration: ServiceRegistration
): Effect.Effect<string, NonLoopbackForbiddenError> =>
  Effect.gen(function* () {
    if (!isStrictLoopbackUrl(registration.url)) {
      return yield* new NonLoopbackForbiddenError({
        url: registration.url,
        message: `Refusing to register non-loopback server URL '${registration.url}'`
      })
    }
    const resolvedFile = path.resolve(serviceFilePath)
    const lockDir = path.join(path.dirname(resolvedFile), ".locks")
    const flockLayer = EffectFlock.makeLayer({ lockRoot: lockDir }).pipe(
      Layer.provide(NodeServices.layer)
    )
    return yield* Effect.gen(function* () {
      const flock = yield* EffectFlock.Service
      return yield* flock.withLock(
        Effect.sync(() => writeServiceRegistrationAtomicSync(resolvedFile, registration)),
        `service-json:${resolvedFile}`,
        lockDir,
        { staleMs: 15_000, timeoutMs: 5_000 }
      )
    }).pipe(
      Effect.provide(flockLayer),
      Effect.orElseSucceed(() => writeServiceRegistrationAtomicSync(resolvedFile, registration))
    )
  })

export function removeServiceRegistrationIfOwnedSync(
  serviceFilePath: string,
  expectedToken: string
): void {
  try {
    const existing = readServiceRegistrationSync(serviceFilePath)
    if (existing?.token === expectedToken) {
      fs.rmSync(serviceFilePath, { force: true })
    }
  } catch {
    // Best-effort cleanup on shutdown
  }
}

export interface StartServerProcessOptions extends ServerFetchOptions {
  readonly hostname?: string | undefined
  readonly port?: number | undefined
  /** Explicit `service.json` path (`false` disables writing `service.json`). */
  readonly serviceFile?: string | false | undefined
  readonly serviceDir?: string | undefined
  readonly homeDir?: string | undefined
  /** Monitor `stdin` EOF/close and stop immediately when parent dies (`--standalone` lease). */
  readonly stdinLease?: boolean | undefined
  readonly stdin?: StdinLikeStream | undefined
  readonly sanitizeEnv?: boolean | undefined
}

export interface StartedServerProcess {
  readonly registration: ServiceRegistration
  readonly serviceFilePath: string | undefined
  readonly handle: ServerFetchHandle
  readonly awaitShutdown: Effect.Effect<void>
  readonly stop: Effect.Effect<void>
}

async function bridgeNodeRequestToFetch(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  baseOrigin: string,
  handler: (request: Request) => Promise<Response>
): Promise<void> {
  const method = req.method ?? "GET"
  const url = `${baseOrigin}${req.url ?? "/"}`
  const headers = new Headers()
  for (const [key, val] of Object.entries(req.headers)) {
    if (typeof val === "string") {
      headers.set(key, val)
    } else if (Array.isArray(val)) {
      headers.set(key, val.join(", "))
    }
  }

  let bodyBytes: Uint8Array | undefined
  if (method !== "GET" && method !== "HEAD") {
    const maxBodyBytes = resolveMaxRequestBodyBytes(
      method,
      req.url ?? "/",
      DEFAULT_MAX_REQUEST_BODY_BYTES
    )
    const chunks: Array<Buffer> = []
    let total = 0
    for await (const chunk of req) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer)
      total += buf.byteLength
      if (total > maxBodyBytes) {
        res.writeHead(413, { "content-type": "application/json" })
        res.end(JSON.stringify({ _tag: "InvalidRequestError", message: "Payload too large" }))
        return
      }
      chunks.push(buf)
    }
    if (total > 0) {
      bodyBytes = Buffer.concat(chunks)
    }
  }

  const abortCtrl = new AbortController()
  const onDisconnect = (): void => {
    if (!abortCtrl.signal.aborted) {
      abortCtrl.abort()
    }
  }
  req.once("aborted", onDisconnect)
  res.once("close", onDisconnect)

  try {
    const webReq = new Request(url, {
      method,
      headers,
      ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {}),
      signal: abortCtrl.signal
    })
    const webRes = await handler(webReq)
    const outHeaders: Record<string, string> = {}
    webRes.headers.forEach((value, key) => {
      outHeaders[key] = value
    })
    res.writeHead(webRes.status, outHeaders)

    if (!webRes.body || method === "HEAD") {
      res.end()
      return
    }

    const reader = webRes.body.getReader()
    const onCancelReader = (): void => {
      void reader.cancel().catch(() => undefined)
    }
    abortCtrl.signal.addEventListener("abort", onCancelReader, { once: true })
    try {
      for (;;) {
        const step = await reader.read()
        if (step.done || res.destroyed || res.writableEnded) break
        res.write(step.value)
      }
      if (!res.destroyed && !res.writableEnded) {
        res.end()
      }
    } finally {
      abortCtrl.signal.removeEventListener("abort", onCancelReader)
      void reader.cancel().catch(() => undefined)
    }
  } catch {
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(500, { "content-type": "application/json" })
      res.end(JSON.stringify({ message: "Internal server error" }))
    } else if (!res.destroyed && !res.writableEnded) {
      res.end()
    }
  } finally {
    req.off("aborted", onDisconnect)
    res.off("close", onDisconnect)
  }
}

function loadOrCreatePersistentHostAuthSync(stateDir: string): {
  readonly serverId: string
  readonly masterSecret: string
} {
  const filePath = path.join(stateDir, "host-auth.json")
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
        readonly serverId?: unknown
        readonly masterSecret?: unknown
      }
      if (
        typeof parsed.serverId === "string" &&
        parsed.serverId.trim().length > 0 &&
        typeof parsed.masterSecret === "string" &&
        parsed.masterSecret.trim().length >= 32
      ) {
        return {
          serverId: parsed.serverId.trim(),
          masterSecret: parsed.masterSecret.trim()
        }
      }
    }
  } catch {
    // Regenerate on corrupt or unreadable file
  }

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const created = {
    serverId: `srv_${crypto.randomBytes(8).toString("hex")}`,
    masterSecret: crypto.randomBytes(32).toString("hex")
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(created, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Best effort on Win32
  }
  return created
}

export const start = Effect.fn("ServerProcess.start")(function* (
  options: StartServerProcessOptions = {}
) {
  const hostname = (options.hostname ?? "127.0.0.1").trim()
  if (!isStrictLoopbackHost(hostname)) {
    return yield* new NonLoopbackForbiddenError({
      url: `http://${hostname}`,
      message: `PsionicServer refuses to bind non-loopback host '${hostname}'`
    })
  }

  if (options.sanitizeEnv !== false) {
    stripServerAuthEnv(getAgentProcessEnv())
  }

  const deadlineMs = Math.max(50, options.shutdownDeadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS)
  const shutdownDone = yield* Deferred.make<void>()
  let stopEffectRef: Effect.Effect<void> | undefined

  const targetServiceFile =
    options.serviceFile === false
      ? undefined
      : resolveServiceFilePath({
          serviceFile: options.serviceFile,
          serviceDir: options.serviceDir,
          homeDir: options.homeDir
        })

  const persistentAuthDir =
    options.pairingStateDir ??
    (targetServiceFile !== undefined ? path.dirname(targetServiceFile) : undefined)
  const persistedAuth =
    persistentAuthDir !== undefined
      ? loadOrCreatePersistentHostAuthSync(persistentAuthDir)
      : undefined

  const token =
    options.token?.trim() ||
    persistedAuth?.masterSecret ||
    crypto.randomBytes(32).toString("hex")
  const effectiveServerId = options.serverId?.trim() || persistedAuth?.serverId

  const effectiveStateDbPath =
    options.stateDbPath !== undefined
      ? options.stateDbPath
      : targetServiceFile !== undefined
        ? resolveSessionCatalogDbPath(
            options.homeDir
              ? path.join(path.resolve(options.homeDir), ".openagents", "psionic-code", "sessions")
              : path.join(path.dirname(targetServiceFile), "sessions")
          )
        : ":memory:"

  const defaultServiceDir = path.resolve(resolveDefaultPsionicServiceDir(options.homeDir))
  const isCustomServiceDir =
    targetServiceFile !== undefined &&
    path.resolve(path.dirname(targetServiceFile)) !== defaultServiceDir
  const isolateImplicitHomeCatalog =
    (targetServiceFile === undefined || isCustomServiceDir) &&
    options.homeDir === undefined &&
    options.externalCatalogHomeDir === undefined &&
    options.externalCatalogRoots === undefined &&
    options.externalCatalog === undefined

  const effectiveCatalogRoots = isolateImplicitHomeCatalog ? [] : options.externalCatalogRoots
  const effectiveCatalogDbPath =
    options.externalCatalogDbPath !== undefined
      ? options.externalCatalogDbPath
      : targetServiceFile !== undefined && !isolateImplicitHomeCatalog
        ? path.join(path.dirname(targetServiceFile), "harness-catalog.sqlite")
        : false
  const effectiveCatalogWatch =
    options.externalCatalogWatch ??
    ((targetServiceFile !== undefined && !isolateImplicitHomeCatalog) ||
      options.externalCatalogRoots !== undefined ||
      options.externalCatalog !== undefined)

  const handle = yield* makeWithContext({
    ...options,
    ...(effectiveServerId !== undefined ? { serverId: effectiveServerId } : {}),
    ...(options.homeDir !== undefined ? { externalCatalogHomeDir: options.homeDir } : {}),
    ...(effectiveCatalogRoots !== undefined ? { externalCatalogRoots: effectiveCatalogRoots } : {}),
    externalCatalogDbPath: effectiveCatalogDbPath,
    externalCatalogWatch: effectiveCatalogWatch,
    stateDbPath: effectiveStateDbPath,
    token,
    shutdownDeadlineMs: deadlineMs,
    onShutdownRequested: () =>
      Effect.suspend(() =>
        stopEffectRef
          ? withoutParentSpan(Effect.forkDetach(stopEffectRef)).pipe(Effect.asVoid)
          : Deferred.succeed(shutdownDone, undefined).pipe(Effect.asVoid)
      )
  })

  const activeSockets = new Set<net.Socket>()
  let baseOrigin = `http://127.0.0.1:0`
  const nodeServer = http.createServer((req, res) => {
    void bridgeNodeRequestToFetch(req, res, baseOrigin, handle.handler)
  })
  nodeServer.on("upgrade", (req, socket, head) => {
    if (!handle.handleUpgrade(req, socket as net.Socket, head)) {
      socket.destroy()
    }
  })
  nodeServer.on("connection", (socket) => {
    activeSockets.add(socket)
    socket.once("close", () => {
      activeSockets.delete(socket)
    })
  })

  yield* Effect.callback<void, Error>((resume) => {
    const onError = (err: Error): void => {
      nodeServer.off("listening", onListening)
      resume(Effect.fail(err))
    }
    const onListening = (): void => {
      nodeServer.off("error", onError)
      resume(Effect.void)
    }
    nodeServer.once("error", onError)
    nodeServer.once("listening", onListening)
    nodeServer.listen(options.port ?? 0, hostname)
    return Effect.sync(() => {
      nodeServer.off("error", onError)
      nodeServer.off("listening", onListening)
    })
  }).pipe(Effect.orDie)

  const addr = nodeServer.address()
  if (!addr || typeof addr === "string") {
    nodeServer.close()
    return yield* Effect.die(new Error("Failed to resolve bound loopback TCP port"))
  }

  const formattedHost = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname
  const url = `http://${formattedHost}:${addr.port}`
  baseOrigin = url
  handle.registerForbiddenPreviewPort(addr.port)

  if (!isStrictLoopbackUrl(url)) {
    nodeServer.close()
    return yield* new NonLoopbackForbiddenError({
      url,
      message: `Bound URL '${url}' failed strict loopback validation`
    })
  }

  const health = yield* handle.host.health()
  const registration: ServiceRegistration = {
    schemaVersion: SERVICE_SCHEMA_VERSION,
    id: health.id,
    version: health.version,
    host: hostname,
    port: addr.port,
    url,
    pid: health.pid,
    token,
    startedAt: health.startedAt
  }

  const serviceFilePath =
    targetServiceFile === undefined
      ? undefined
      : yield* writeServiceRegistrationLocked(targetServiceFile, registration)

  let stopped = false
  const stopEffect: Effect.Effect<void> = Effect.suspend(() => {
    if (stopped) return Deferred.await(shutdownDone)
    stopped = true
    const doneTrack = Teardown.track("psionic-server-process-close")
    return Effect.gen(function* () {
      if (serviceFilePath) {
        removeServiceRegistrationIfOwnedSync(serviceFilePath, token)
      }
      yield* handle.host.beginShutdown(deadlineMs).pipe(Effect.ignore)
      yield* Effect.sync(() => {
        for (const sock of activeSockets) {
          sock.destroy()
        }
        activeSockets.clear()
      })
      yield* Effect.callback<void>((resume) => {
        nodeServer.close(() => resume(Effect.void))
      }).pipe(Effect.timeoutOption(Duration.millis(deadlineMs)), Effect.ignore)
      yield* Deferred.succeed(shutdownDone, undefined).pipe(Effect.ignore)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          doneTrack()
        })
      )
    )
  })
  stopEffectRef = stopEffect

  yield* Effect.addFinalizer(() => stopEffect)

  if (options.stdinLease === true) {
    yield* attachStdinParentLease(() => stopEffect, options.stdin)
  }

  return {
    registration,
    serviceFilePath,
    handle,
    awaitShutdown: Deferred.await(shutdownDone),
    stop: stopEffect
  } satisfies StartedServerProcess
})

export const ServerProcess = {
  SERVICE_SCHEMA_VERSION,
  DEFAULT_MAX_REQUEST_BODY_BYTES,
  ServiceRegistrationSchema,
  resolveDefaultPsionicServiceDir,
  resolveServiceFilePath,
  readServiceRegistrationSync,
  writeServiceRegistrationAtomicSync,
  writeServiceRegistrationLocked,
  removeServiceRegistrationIfOwnedSync,
  start
} as const
