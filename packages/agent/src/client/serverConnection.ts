/**
 * `ServerConnection.resolve` — Unified client/server topology resolver for TUI,
 * `-p` headless, `acp` stdio, Desktop, and `--standalone` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/cli/src/services/{server-connection,standalone}.ts`, MIT).
 */
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { InvalidRequestError, NonLoopbackForbiddenError } from "../protocol/errors.ts"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"
import type { ServerHealthInfo } from "../protocol/session.ts"
import type { ServerFetchHandle, ServerFetchOptions } from "../server/fetch.ts"
import type {
  StartedServerProcess,
  StartServerProcessOptions
} from "../server/serverProcess.ts"
import {
  readServiceRegistrationSync,
  resolveServiceFilePath,
  type ServiceRegistration
} from "../server/serviceRegistration.ts"
import {
  makePsionicClient,
  type FetchLike,
  type PsionicClientShape
} from "./psionicClient.ts"

export type VersionMismatchPolicy = "evict-older" | "replace" | "ignore" | "error"

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: ReadonlyArray<string>
}

function parseSemver(raw: string): ParsedSemver | undefined {
  const cleaned = raw.trim().replace(/^v/i, "")
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (!match) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : []
  }
}

/**
 * Compare two SemVer strings (`< 0` when `a < b`, `0` when equal, `> 0` when `a > b`).
 * Used for forward-only daemon eviction (`daemonVersion < clientVersion`).
 */
export function compareSemver(a: string, b: string): number {
  if (a.trim() === b.trim()) return 0
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) {
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0
  if (pa.prerelease.length === 0) return 1
  if (pb.prerelease.length === 0) return -1
  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length)
  for (let i = 0; i < maxLen; i += 1) {
    const segA = pa.prerelease[i]
    const segB = pb.prerelease[i]
    if (segA === undefined) return -1
    if (segB === undefined) return 1
    if (segA === segB) continue
    const numA = /^\d+$/.test(segA) ? Number(segA) : undefined
    const numB = /^\d+$/.test(segB) ? Number(segB) : undefined
    if (numA !== undefined && numB !== undefined) {
      return numA < numB ? -1 : 1
    }
    if (numA !== undefined) return -1
    if (numB !== undefined) return 1
    return segA < segB ? -1 : 1
  }
  return 0
}

export type ResolvedConnectionMode =
  | "attached"
  | "started"
  | "in-process"
  | "standalone-in-process"
  | "standalone-child"

export interface ResolveServerConnectionOptions {
  /** Explicit server URL (`--server http://127.0.0.1:PORT`). */
  readonly server?: string | undefined
  /** Explicit bearer token when connecting to `server`. */
  readonly token?: string | undefined
  /** Isolated single-client mode (`--standalone`). */
  readonly standalone?: boolean | undefined
  /** Optional command (`[exec, ...args]`) to spawn a `--standalone` child with `stdin: "pipe"` EOF lease. */
  readonly standaloneChildCommand?: ReadonlyArray<string> | undefined
  /** Optional command (`[exec, ...args]`) to spawn a detached background daemon when `autostart: true`. */
  readonly detachedDaemonCommand?: ReadonlyArray<string> | undefined
  /** Start/ensure a background daemon if none is running (`true` for `--server`/TUI, `false` for `-p`/`acp`). */
  readonly autostart?: boolean | undefined
  /** Action when a running `service.json` daemon has a mismatched version (default: `"evict-older"`). */
  readonly mismatch?: VersionMismatchPolicy | undefined
  /** Enforce strict loopback URL check (`true` by default). */
  readonly strictLoopback?: boolean | undefined
  /** Expected server version string for mismatch comparison. */
  readonly version?: string | undefined
  /** Workspace directory header context (`x-psionic-directory`). */
  readonly directory?: string | undefined
  /** Explicit `service.json` file path override. */
  readonly serviceFile?: string | undefined
  readonly serviceDir?: string | undefined
  readonly homeDir?: string | undefined
  /** Custom `fetch` transport for `server` attachment (e.g. Tear virtual HTTP switch). */
  readonly fetch?: FetchLike | undefined
  /** Options forwarded when building an in-process `ServerFetch` or `ServerProcess`. */
  readonly serverOptions?: ServerFetchOptions & StartServerProcessOptions | undefined
}

export interface ResolvedServerConnection {
  readonly mode: ResolvedConnectionMode
  readonly url: string
  readonly token?: string | undefined
  readonly standalone: boolean
  readonly inProcess: boolean
  readonly client: PsionicClientShape
  readonly health: ServerHealthInfo
  readonly registration?: ServiceRegistration | undefined
  readonly fetchHandle?: ServerFetchHandle | undefined
  readonly startedProcess?: StartedServerProcess | undefined
  readonly childPid?: number | undefined
}

const ReadyLineSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.optionalKey(Schema.String)
})
const decodeReadyLine = Schema.decodeUnknownOption(Schema.fromJsonString(ReadyLineSchema))

const spawnStandaloneChildWithStdinLease = Effect.fn(
  "ServerConnection.spawnStandaloneChildWithStdinLease"
)(function* (
  command: ReadonlyArray<string>,
  options: {
    readonly directory?: string | undefined
    readonly strictLoopback: boolean
  }
) {
  const [executable, ...args] = command
  if (!executable) {
    return yield* new InvalidRequestError({
      field: "standaloneChildCommand",
      message: "standaloneChildCommand must not be empty"
    })
  }
  const leaseToken = crypto.randomBytes(32).toString("hex")
  const child = spawn(executable, [...args], {
    cwd: options.directory ?? process.cwd(),
    env: {
      ...process.env,
      SSH_CONNECTION: "1",
      PSIONIC_SERVER_TOKEN: leaseToken
    },
    // Kernel-enforced parent lease: OS closes child stdin pipe even on `kill -9` of parent!
    stdio: ["pipe", "pipe", "ignore"]
  })

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      try {
        child.stdin?.end()
      } catch {
        // Ignore
      }
      if (child.exitCode === null && !child.killed) {
        try {
          child.kill("SIGTERM")
        } catch {
          // Ignore
        }
      }
    })
  )

  const readyInfo = yield* Effect.callback<
    { readonly url: string; readonly token: string },
    InvalidRequestError
  >((resume) => {
    let buf = ""
    let settled = false
    const finishErr = (msg: string): void => {
      if (settled) return
      settled = true
      cleanup()
      resume(Effect.fail(new InvalidRequestError({ message: msg })))
    }
    const onData = (chunk: Buffer | string): void => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line.length > 0) {
          const parsed = decodeReadyLine(line)
          if (parsed._tag === "Some") {
            settled = true
            cleanup()
            resume(
              Effect.succeed({
                url: parsed.value.url,
                token: parsed.value.token ?? leaseToken
              })
            )
            return
          }
        }
        nl = buf.indexOf("\n")
      }
    }
    const onExit = (code: number | null): void => {
      finishErr(`Standalone child server exited (${code ?? "signal"}) before reporting readiness`)
    }
    const cleanup = (): void => {
      child.stdout?.off("data", onData)
      child.off("exit", onExit)
    }
    child.stdout?.on("data", onData)
    child.once("exit", onExit)
    // Keep draining stdout after readiness so later writes never hit EPIPE
    child.stdout?.on("data", () => {})
    return Effect.sync(cleanup)
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(5),
      orElse: () =>
        Effect.fail(
          new InvalidRequestError({
            message: "Timed out waiting for standalone child server readiness"
          })
        )
    })
  )

  if (options.strictLoopback && !isStrictLoopbackUrl(readyInfo.url)) {
    return yield* new NonLoopbackForbiddenError({
      url: readyInfo.url,
      message: `Standalone child reported non-loopback URL '${readyInfo.url}'`
    })
  }

  const client = makePsionicClient({
    baseUrl: readyInfo.url,
    token: readyInfo.token,
    directory: options.directory,
    strictLoopback: options.strictLoopback
  })
  const health = yield* client.health()

  return {
    mode: "standalone-child" as const,
    url: readyInfo.url,
    token: readyInfo.token,
    standalone: true,
    inProcess: false,
    client,
    health,
    childPid: child.pid
  } satisfies ResolvedServerConnection
})

const spawnDetachedDaemonAndWait = Effect.fn("ServerConnection.spawnDetachedDaemonAndWait")(
  function* (
    command: ReadonlyArray<string>,
    serviceFilePath: string,
    options: {
      readonly directory?: string | undefined
      readonly strictLoopback: boolean
    }
  ) {
    const [executable, ...args] = command
    if (!executable) {
      return yield* new InvalidRequestError({
        field: "detachedDaemonCommand",
        message: "detachedDaemonCommand must not be empty"
      })
    }
    const child = spawn(executable, [...args], {
      cwd: options.directory ?? process.cwd(),
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        SSH_CONNECTION: "1",
        PSIONIC_SERVICE_FILE: serviceFilePath
      }
    })
    child.unref()

    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const reg = readServiceRegistrationSync(serviceFilePath)
      if (reg) {
        const candidate = makePsionicClient({
          baseUrl: reg.url,
          token: reg.token,
          directory: options.directory,
          strictLoopback: options.strictLoopback
        })
        const probed = yield* candidate.health().pipe(Effect.option)
        if (probed._tag === "Some") {
          return {
            mode: "started" as const,
            url: reg.url,
            token: reg.token,
            standalone: false,
            inProcess: false,
            client: candidate,
            health: probed.value,
            registration: reg,
            childPid: child.pid
          } satisfies ResolvedServerConnection
        }
      }
      yield* Effect.sleep(Duration.millis(40))
    }

    return yield* new InvalidRequestError({
      message: `Timed out waiting for detached Psionic daemon to register ${serviceFilePath}`
    })
  }
)

export const resolve = Effect.fn("ServerConnection.resolve")(function* (
  options: ResolveServerConnectionOptions = {}
) {
  const strictLoopback = options.strictLoopback !== false
  const mismatch: VersionMismatchPolicy = options.mismatch ?? "evict-older"

  if (options.server !== undefined && options.standalone === true) {
    return yield* new InvalidRequestError({
      message: "--server and --standalone cannot be combined"
    })
  }

  // 1. Explicit `--server <url>`
  if (options.server !== undefined) {
    const targetUrl = options.server.trim().replace(/\/+$/, "")
    if (strictLoopback && !isStrictLoopbackUrl(targetUrl)) {
      return yield* new NonLoopbackForbiddenError({
        url: targetUrl,
        message: `Blocked non-loopback --server URL '${targetUrl}'`
      })
    }
    const client = makePsionicClient({
      baseUrl: targetUrl,
      token: options.token,
      directory: options.directory,
      strictLoopback,
      fetch: options.fetch
    })
    const health = yield* client.health()
    return {
      mode: "attached",
      url: targetUrl,
      token: options.token,
      standalone: false,
      inProcess: false,
      client,
      health
    } satisfies ResolvedServerConnection
  }

  // 2. `--standalone` (isolated child w/ stdin EOF lease OR 0-TCP in-process ServerFetch)
  if (options.standalone === true) {
    if (options.standaloneChildCommand && options.standaloneChildCommand.length > 0) {
      return yield* spawnStandaloneChildWithStdinLease(options.standaloneChildCommand, {
        directory: options.directory,
        strictLoopback
      })
    }
    const { makeWithContext } = yield* Effect.promise(() => import("../server/fetch.ts"))
    const fetchHandle = yield* makeWithContext({
      ...options.serverOptions,
      ...(options.version !== undefined ? { version: options.version } : {}),
      ...(options.directory !== undefined ? { defaultDirectory: options.directory } : {})
    })
    const client = makePsionicClient({
      baseUrl: "http://127.0.0.1:0",
      directory: options.directory,
      strictLoopback: true,
      fetch: fetchHandle.handler
    })
    const health = yield* client.health()
    return {
      mode: "standalone-in-process",
      url: "http://127.0.0.1:0",
      standalone: true,
      inProcess: true,
      client,
      health,
      fetchHandle
    } satisfies ResolvedServerConnection
  }

  // 3. Managed `service.json` discovery
  const serviceFilePath = resolveServiceFilePath({
    serviceFile: options.serviceFile,
    serviceDir: options.serviceDir,
    homeDir: options.homeDir
  })
  const existingReg = readServiceRegistrationSync(serviceFilePath)

  if (existingReg) {
    const existingClient = makePsionicClient({
      baseUrl: existingReg.url,
      token: existingReg.token,
      directory: options.directory,
      strictLoopback,
      fetch: options.fetch
    })
    const probedHealth = yield* existingClient.health().pipe(Effect.option)
    if (probedHealth._tag === "Some") {
      const health = probedHealth.value
      const daemonCompatible =
        options.version === undefined ||
        mismatch === "ignore" ||
        health.version === options.version ||
        (mismatch === "evict-older" && compareSemver(health.version, options.version) >= 0)

      if (daemonCompatible) {
        return {
          mode: "attached",
          url: existingReg.url,
          token: existingReg.token,
          standalone: false,
          inProcess: false,
          client: existingClient,
          health,
          registration: existingReg
        } satisfies ResolvedServerConnection
      }

      if (options.autostart === true) {
        if (mismatch === "error") {
          return yield* new InvalidRequestError({
            message: `Running daemon version (${health.version}) does not match client version (${options.version})`
          })
        }
        // Forward-only semver eviction (`evict-older` when daemonVersion < clientVersion) or explicit `replace`
        yield* existingClient.shutdown().pipe(Effect.ignore)
        const waitDeadline = Date.now() + 1_500
        while (Date.now() < waitDeadline) {
          const stillAlive = yield* existingClient.health().pipe(Effect.option)
          if (stillAlive._tag === "None") break
          yield* Effect.sleep(Duration.millis(25))
        }
      } else {
        // Non-autostart client (`-p`, `acp`, etc.) attaches to live older daemon rather than spawning unbound copy
        return {
          mode: "attached",
          url: existingReg.url,
          token: existingReg.token,
          standalone: false,
          inProcess: false,
          client: existingClient,
          health,
          registration: existingReg
        } satisfies ResolvedServerConnection
      }
    }
  }

  // 4. `autostart: true` -> start fresh ServerProcess (or detached daemon) & attach
  if (options.autostart === true) {
    if (options.detachedDaemonCommand && options.detachedDaemonCommand.length > 0) {
      return yield* spawnDetachedDaemonAndWait(options.detachedDaemonCommand, serviceFilePath, {
        directory: options.directory,
        strictLoopback
      })
    }
    const { start: startServerProcess } = yield* Effect.promise(
      () => import("../server/serverProcess.ts")
    )
    const started = yield* startServerProcess({
      ...options.serverOptions,
      ...(options.version !== undefined ? { version: options.version } : {}),
      ...(options.directory !== undefined ? { defaultDirectory: options.directory } : {}),
      serviceFile: serviceFilePath
    })
    const client = makePsionicClient({
      baseUrl: started.registration.url,
      token: started.registration.token,
      directory: options.directory,
      strictLoopback,
      fetch: options.fetch
    })
    const health = yield* client.health()
    return {
      mode: "started",
      url: started.registration.url,
      token: started.registration.token,
      standalone: false,
      inProcess: false,
      client,
      health,
      registration: started.registration,
      startedProcess: started
    } satisfies ResolvedServerConnection
  }

  // 5. `autostart: false` (default for `-p` & `acp`) -> 0-TCP in-process `ServerFetch`
  const { makeWithContext } = yield* Effect.promise(() => import("../server/fetch.ts"))
  const fetchHandle = yield* makeWithContext({
    ...options.serverOptions,
    ...(options.version !== undefined ? { version: options.version } : {}),
    ...(options.directory !== undefined ? { defaultDirectory: options.directory } : {})
  })
  const client = makePsionicClient({
    baseUrl: "http://127.0.0.1:0",
    directory: options.directory,
    strictLoopback: true,
    fetch: fetchHandle.handler
  })
  const health = yield* client.health()
  return {
    mode: "in-process",
    url: "http://127.0.0.1:0",
    standalone: false,
    inProcess: true,
    client,
    health,
    fetchHandle
  } satisfies ResolvedServerConnection
})

export const ServerConnection = { compareSemver, resolve } as const
