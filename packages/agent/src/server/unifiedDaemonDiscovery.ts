/**
 * Unified `0o600` `service.json` Loopback Daemon Discovery & Dual REST + `/mcp`
 * Client Descriptor Builder (`#14967`).
 *
 * Allows `apps/desktop`, `psi` CLI/TUI, `--serve` Web UI, and Streamable HTTP MCP
 * clients to discover and share the exact same `127.0.0.1` `SessionHost` daemon.
 * Pure Effect v4 (`0` interior `Effect.run*` escapes).
 */
import fs from "node:fs"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  makePsionicClient,
  PsionicTransportError,
  type FetchLike,
  type PsionicClientError,
  type PsionicClientShape
} from "../client/psionicClient.ts"
import { parseGuardedMcpJsonEffect } from "../mcp/mcpWireGuard.ts"
import { PSIONIC_DIRECTORY_HEADER } from "../protocol/api.ts"
import { NonLoopbackForbiddenError } from "../protocol/errors.ts"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"
import type { ServerHealthInfo } from "../protocol/session.ts"
import {
  MCP_LEGACY_PROTOCOL_VERSION,
  MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
  type LoopbackMcpJsonRpcResponse
} from "./loopbackMcpHttp.ts"
import {
  readServiceRegistrationSync,
  resolveServiceFilePath,
  type ServiceRegistration
} from "./serverProcess.ts"

export interface LoopbackMcpEndpointDescriptor {
  readonly transport: "streamable-http"
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly protocolVersions: readonly [
    typeof MCP_STREAMABLE_HTTP_PROTOCOL_VERSION,
    typeof MCP_LEGACY_PROTOCOL_VERSION
  ]
}

export interface DiscoverUnifiedDaemonOptions {
  readonly serviceFile?: string | undefined
  readonly serviceDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly directory?: string | undefined
  readonly enforceMode0600?: boolean | undefined
  readonly fetch?: FetchLike | undefined
}

export interface UnifiedLoopbackDaemonDescriptor {
  readonly serverId: string
  readonly version: string
  readonly pid: number
  readonly baseUrl: string
  readonly webUrl: string
  readonly restApiUrl: string
  readonly eventSseUrl: string
  readonly mcpUrl: string
  readonly token: string
  readonly serviceFilePath: string
  readonly registration: ServiceRegistration
  readonly health?: ServerHealthInfo | undefined
  readonly restClient: PsionicClientShape
  readonly mcp: LoopbackMcpEndpointDescriptor
  readonly callMcp: <T = unknown>(
    method: string,
    params?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<T, PsionicClientError>
}

function hasOwnerOnlyPermissions(filePath: string): boolean {
  if (process.platform === "win32") return true
  try {
    const stat = fs.statSync(filePath)
    return (stat.mode & 0o077) === 0
  } catch {
    return false
  }
}

function normalizeFetch(custom?: FetchLike): (request: Request) => Promise<Response> {
  if (!custom) {
    return (req) => globalThis.fetch(req)
  }
  return (req) => (custom as (request: Request) => Promise<Response>)(req)
}

export function buildUnifiedLoopbackDaemonDescriptor(
  registration: ServiceRegistration,
  options?: {
    readonly serviceFilePath?: string | undefined
    readonly directory?: string | undefined
    readonly health?: ServerHealthInfo | undefined
    readonly fetch?: FetchLike | undefined
  }
): UnifiedLoopbackDaemonDescriptor {
  const baseUrl = registration.url.trim().replace(/\/+$/, "")
  if (!isStrictLoopbackUrl(baseUrl)) {
    throw new Error(`Refusing non-loopback unified daemon URL '${baseUrl}'`)
  }
  const serviceFilePath = options?.serviceFilePath ?? resolveServiceFilePath()
  const directory = options?.directory?.trim() || undefined
  const mcpUrl = `${baseUrl}/mcp`
  const mcpHeaders: Record<string, string> = {
    authorization: `Bearer ${registration.token}`,
    accept: "application/json, text/event-stream",
    "content-type": "application/json"
  }
  if (directory) {
    mcpHeaders[PSIONIC_DIRECTORY_HEADER] = encodeURIComponent(directory)
  }

  const restClient = makePsionicClient({
    baseUrl,
    token: registration.token,
    directory,
    strictLoopback: true,
    fetch: options?.fetch
  })

  const executeFetch = normalizeFetch(options?.fetch)
  let rpcSeq = 0

  const callMcp = <T = unknown>(
    method: string,
    params?: Readonly<Record<string, unknown>>
  ): Effect.Effect<T, PsionicClientError> =>
    Effect.gen(function* () {
      if (!isStrictLoopbackUrl(mcpUrl)) {
        return yield* new NonLoopbackForbiddenError({
          url: mcpUrl,
          message: `Blocked non-loopback MCP URL '${mcpUrl}'`
        })
      }
      rpcSeq += 1
      const reqId = `mcp_${rpcSeq}`
      const req = new Request(mcpUrl, {
        method: "POST",
        headers: mcpHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: reqId,
          method,
          ...(params !== undefined ? { params } : {})
        })
      })
      const res = yield* Effect.tryPromise({
        try: () => executeFetch(req),
        catch: (err) =>
          new PsionicTransportError({
            url: mcpUrl,
            reason: "network",
            message: err instanceof Error ? err.message : String(err)
          })
      })
      const rawText = yield* Effect.tryPromise({
        try: () => res.text(),
        catch: (err) =>
          new PsionicTransportError({
            url: mcpUrl,
            reason: "network",
            status: res.status,
            message: err instanceof Error ? err.message : String(err)
          })
      })
      if (res.status < 200 || res.status >= 300) {
        return yield* new PsionicTransportError({
          url: mcpUrl,
          reason: "protocol",
          status: res.status,
          message: rawText.trim() || `HTTP ${res.status} from ${mcpUrl}`
        })
      }
      const parsed = yield* parseGuardedMcpJsonEffect<LoopbackMcpJsonRpcResponse>(rawText).pipe(
        Effect.mapError(
          (err) =>
            new PsionicTransportError({
              url: mcpUrl,
              reason: "protocol",
              status: res.status,
              message: err.message
            })
        )
      )
      if (parsed.error) {
        return yield* new PsionicTransportError({
          url: mcpUrl,
          reason: "protocol",
          status: res.status,
          message: `MCP error ${parsed.error.code}: ${parsed.error.message}`
        })
      }
      return parsed.result as T
    })

  return {
    serverId: registration.id,
    version: registration.version,
    pid: registration.pid,
    baseUrl,
    webUrl: `${baseUrl}/`,
    restApiUrl: `${baseUrl}/api`,
    eventSseUrl: `${baseUrl}/api/event`,
    mcpUrl,
    token: registration.token,
    serviceFilePath,
    registration,
    ...(options?.health !== undefined ? { health: options.health } : {}),
    restClient,
    mcp: {
      transport: "streamable-http",
      url: mcpUrl,
      headers: mcpHeaders,
      protocolVersions: [MCP_STREAMABLE_HTTP_PROTOCOL_VERSION, MCP_LEGACY_PROTOCOL_VERSION]
    },
    callMcp
  }
}

export function readUnifiedLoopbackDaemonSync(
  options: DiscoverUnifiedDaemonOptions = {}
): UnifiedLoopbackDaemonDescriptor | undefined {
  const serviceFilePath = resolveServiceFilePath({
    serviceFile: options.serviceFile,
    serviceDir: options.serviceDir,
    homeDir: options.homeDir
  })
  if (options.enforceMode0600 !== false && !hasOwnerOnlyPermissions(serviceFilePath)) {
    return undefined
  }
  const registration = readServiceRegistrationSync(serviceFilePath)
  if (!registration) return undefined
  return buildUnifiedLoopbackDaemonDescriptor(registration, {
    serviceFilePath,
    directory: options.directory,
    fetch: options.fetch
  })
}

export const discoverLiveUnifiedLoopbackDaemon = Effect.fn(
  "UnifiedLoopbackDaemon.discoverLive"
)(function* (options: DiscoverUnifiedDaemonOptions = {}) {
  const candidate = readUnifiedLoopbackDaemonSync(options)
  if (!candidate) {
    return Option.none<UnifiedLoopbackDaemonDescriptor>()
  }
  const healthOpt = yield* candidate.restClient.health().pipe(Effect.option)
  if (healthOpt._tag === "None") {
    return Option.none<UnifiedLoopbackDaemonDescriptor>()
  }
  return Option.some(
    buildUnifiedLoopbackDaemonDescriptor(candidate.registration, {
      serviceFilePath: candidate.serviceFilePath,
      directory: options.directory,
      health: healthOpt.value,
      fetch: options.fetch
    })
  )
})
