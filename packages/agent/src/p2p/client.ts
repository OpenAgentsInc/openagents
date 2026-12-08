// Firm reason: 6 (Approved packages/agent TypeScript module — Effect v4 P2P client for unified openagents-host p2p serve ALPN Router, #14445 Wave P5)
import { spawn, type ChildProcess } from "node:child_process"
import { Data, Deferred, Duration, Effect, FileSystem, ManagedRuntime, Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { P2pEndpointAddr } from "@openagentsinc/shared/p2p-endpoint.ts"

class P2pClientError extends Data.TaggedError("P2pClientError")<{
  readonly message: string
}> {}

const p2pClientRuntime = ManagedRuntime.make(NodePersistenceLayer)

export const PYLON_ROUTE_ALPN = "/openagents/pylon-route/1" as const

export const PYLON_POOLED_PRODUCT_IDS = [
  "psionic.cluster.inference.pooled.remote_whole_request",
  "psionic.cluster.inference.pooled.replicated",
  "psionic.cluster.inference.pooled.dense_split",
  "psionic.cluster.inference.pooled.sparse_expert"
] as const

export type PylonPooledProductId = (typeof PYLON_POOLED_PRODUCT_IDS)[number]

export type PylonAtLevel =
  | "open"
  | "hardened-os"
  | "measured-bare-metal"
  | "tee-gpu"
  | "tee-cloud"

export type PylonRouteRefusalCode =
  | "ALLOW"
  | "REFUSE_PRIVATE_SCOPE"
  | "REFUSE_TIER_MISMATCH"
  | "REFUSE_INVALID_SELECTOR"
  | "REFUSE_EMPTY_ROUTE"
  | "REFUSE_PRODUCT_MISMATCH"
  | "REFUSE_UNVERIFIED_PEER"
  | "REFUSE_UNKNOWN"

export interface PylonCacheAffinityEntry {
  readonly seq: number
  readonly model: string
  readonly saltHex: string
  readonly prefixHashHex: string
  readonly hopRttMs: number
}

export interface PylonRoutePeerEntry {
  readonly endpointIdHex: string
  readonly seq: number
  readonly issuedAtMs: number
  readonly hopRttMs: number
  readonly model: string
  readonly tier: PylonAtLevel
  readonly productIds: ReadonlyArray<PylonPooledProductId>
  readonly pipelineId: string
  readonly stageIndex: number
  readonly stageCount: number
  readonly cacheAffinities: ReadonlyArray<PylonCacheAffinityEntry>
}

export interface PylonRefusedPeerEntry {
  readonly endpointIdHex: string
  readonly model: string
  readonly tier: PylonAtLevel
  readonly pipelineId: string
  readonly stageIndex: number
  readonly stageCount: number
  readonly refusalCode: PylonRouteRefusalCode
}

export interface PylonRouteTableResponse {
  readonly ok: boolean
  readonly alpn: typeof PYLON_ROUTE_ALPN
  readonly passivePull: boolean
  readonly gossipFramesSentByClient: number
  readonly selector: string
  readonly model: string
  readonly isPrivate: boolean
  readonly minTier: PylonAtLevel
  readonly productId: string
  readonly refusalCode: PylonRouteRefusalCode
  readonly rejectedGossipCount: number
  readonly verifiedAffinitiesCount: number
  readonly canonicalProductIds: ReadonlyArray<PylonPooledProductId>
  readonly verifiedPeers: ReadonlyArray<PylonRoutePeerEntry>
  readonly refusedPeers: ReadonlyArray<PylonRefusedPeerEntry>
}

export interface SignedPylonGossipEnvelope {
  readonly kind: "node-record" | "cache-affinity"
  readonly domain: string
  readonly endpointIdHex: string
  readonly seq: number
  readonly issuedAtMs: number
  readonly ttlMs: number
  readonly hopRttMs: number
  readonly recordBytesHex: string
  readonly sigHex: string
}

export interface HostCtlAlpnResponse {
  readonly ok: boolean
  readonly alpn: string
  readonly endpointId: string
  readonly rpkSpkiBytes: number
  readonly acceptedTotal: number
  readonly rejectedTotal: number
  readonly supportedAlpns: ReadonlyArray<string>
  readonly passiveRouteAlpn?: string | undefined
}

export interface BaoStreamAlpnResponse {
  readonly ok: boolean
  readonly alpn: string
  readonly format: "blake3_bao_1kib"
  readonly chunks: number
  readonly bytes: number
  readonly blake3Root: string
}

export interface P2pServeHandle {
  readonly proc: ChildProcess
  readonly addr: P2pEndpointAddr & { readonly rpkSpkiBytes?: number }
  readonly waitDone: () => Promise<{ readonly exitCode: number | null; readonly stderr: string }>
  readonly kill: () => void
}

const waitForJsonFileEffect = <T>(
  filePath: string,
  timeoutMs = 8_000
): Effect.Effect<T, P2pClientError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const poll = Effect.gen(function* () {
      while (true) {
        const rawOpt = yield* fileSys.readFileString(filePath, "utf8").pipe(Effect.option)
        if (Option.isSome(rawOpt)) {
          const raw = rawOpt.value.trim()
          if (raw.startsWith("{") && raw.endsWith("}")) {
            try {
              return JSON.parse(raw) as T
            } catch (err) {
              recordNonFatalError("p2p/client", err, `parse-addr-retry:${filePath}`)
            }
          }
        }
        yield* Effect.sleep(Duration.millis(25))
      }
    })
    const result = yield* poll.pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
    if (Option.isNone(result)) {
      return yield* Effect.fail(new P2pClientError({ message: `Timed out waiting for ${filePath}` }))
    }
    return result.value
  })

const terminateChildSafely = (proc: ChildProcess): void => {
  if (proc.exitCode !== null || proc.killed) return
  try {
    proc.kill("SIGKILL")
  } catch (err) {
    recordNonFatalError("p2p/client", err, "terminate-child")
  }
}

export const startP2pAlpnServer = async (opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly keySeedHex: string
  readonly addrFile: string
  readonly allowPeerHex?: string | undefined
  readonly blobFile?: string | undefined
  readonly gitBundleFile?: string | undefined
  readonly gossipFile?: string | undefined
  readonly maxReqs?: number | undefined
  readonly timeoutSeconds?: number | undefined
}): Promise<P2pServeHandle> => {
  const args = [
    "p2p",
    "serve",
    "--key-seed-hex",
    opts.keySeedHex,
    "--addr-file",
    opts.addrFile,
    "--timeout-s",
    String(opts.timeoutSeconds ?? 30)
  ]
  if (opts.allowPeerHex) args.push("--allow-peer", opts.allowPeerHex)
  if (opts.blobFile) args.push("--blob-file", opts.blobFile)
  if (opts.gitBundleFile) args.push("--git-bundle", opts.gitBundleFile)
  if (opts.gossipFile) args.push("--gossip-file", opts.gossipFile)
  if (opts.maxReqs !== undefined && opts.maxReqs > 0) args.push("--max-reqs", String(opts.maxReqs))

  const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
  let stderr = ""
  proc.stderr.on("data", (d: Buffer) => {
    stderr += d.toString("utf8")
  })
  const exitDeferred = p2pClientRuntime.runSync(
    Deferred.make<{ readonly exitCode: number | null; readonly stderr: string }>()
  )
  proc.once("exit", (code) => {
    p2pClientRuntime.runSync(Deferred.succeed(exitDeferred, { exitCode: code, stderr }))
  })
  const addr = await p2pClientRuntime.runPromise(
    waitForJsonFileEffect<P2pEndpointAddr & { readonly rpkSpkiBytes?: number }>(opts.addrFile)
  )
  return {
    proc,
    addr,
    waitDone: () => p2pClientRuntime.runPromise(Deferred.await(exitDeferred)),
    kill: () => {
      terminateChildSafely(proc)
    }
  }
}

/**
 * Effect v4 P2P client calling any registered ALPN on `openagents-host p2p serve`
 * (including `/openagents/host-ctl/1`, `/openagents/blob/1`, `/openagents/git-sync/1`)
 * with native `#authority` BLAKE3/Bao 1 KiB verified streaming.
 */
export const callP2pAlpnEffect = <T>(opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly peerAddrFile: string
  readonly alpn: string
  readonly keySeedHex: string
  readonly body?: string | undefined
  readonly outFile?: string | undefined
  readonly timeoutMs?: number | undefined
}): Effect.Effect<
  { readonly exitCode: number | null; readonly json: T | null; readonly stdout: string; readonly stderr: string },
  never
> =>
  Effect.suspend(() => {
    let stdout = ""
    let stderr = ""
    return Effect.callback<{
      readonly exitCode: number | null
      readonly json: T | null
      readonly stdout: string
      readonly stderr: string
    }>((resume) => {
      const args = [
        "p2p",
        "call",
        "--peer-addr",
        opts.peerAddrFile,
        "--alpn",
        opts.alpn,
        "--key-seed-hex",
        opts.keySeedHex,
        "--body",
        opts.body ?? "bao"
      ]
      if (opts.outFile) args.push("--out", opts.outFile)
      const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
      let settled = false
      proc.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8")
      })
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8")
      })
      proc.once("exit", (code) => {
        if (settled) return
        settled = true
        let json: T | null = null
        const trimmed = stdout.trim()
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          try {
            json = JSON.parse(trimmed) as T
          } catch {
            json = null
          }
        }
        resume(Effect.succeed({ exitCode: code, json, stdout, stderr }))
      })
      return Effect.sync(() => {
        if (!settled) {
          settled = true
          terminateChildSafely(proc)
        }
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(opts.timeoutMs ?? 15_000)),
      Effect.map((opt) =>
        Option.getOrElse(opt, () => ({
          exitCode: 124,
          json: null,
          stdout,
          stderr: `${stderr}\np2p call timed out`
        }))
      )
    )
  })

export interface FetchPylonRouteTableOptions {
  readonly hostBin: string
  readonly cwd: string
  readonly peerAddrFile: string
  readonly keySeedHex: string
  readonly selector?: string | undefined
  readonly minTier?: PylonAtLevel | undefined
  readonly isPrivate?: boolean | undefined
  readonly privateNodes?: ReadonlyArray<string> | undefined
  readonly productId?: PylonPooledProductId | string | undefined
  readonly timeoutMs?: number | undefined
}

const buildPylonRouteQueryBody = (opts: FetchPylonRouteTableOptions): string => {
  const query: Record<string, unknown> = {}
  if (opts.selector !== undefined) query["selector"] = opts.selector
  if (opts.minTier !== undefined) query["minTier"] = opts.minTier
  if (opts.isPrivate !== undefined) query["isPrivate"] = opts.isPrivate
  if (opts.privateNodes !== undefined) query["privateNodes"] = [...opts.privateNodes]
  if (opts.productId !== undefined) query["productId"] = opts.productId
  return JSON.stringify(query)
}

/**
 * Passive client route-table pull over `/openagents/pylon-route/1` (Slice 2, #14555):
 * retrieves verified origin-signed peers and 4 pooled product IDs in one RPC without joining O(n^2) gossip.
 */
export const fetchPylonRouteTableEffect = (
  opts: FetchPylonRouteTableOptions
): Effect.Effect<
  {
    readonly exitCode: number | null
    readonly json: PylonRouteTableResponse | null
    readonly stdout: string
    readonly stderr: string
  },
  never
> =>
  callP2pAlpnEffect<PylonRouteTableResponse>({
    hostBin: opts.hostBin,
    cwd: opts.cwd,
    peerAddrFile: opts.peerAddrFile,
    alpn: PYLON_ROUTE_ALPN,
    keySeedHex: opts.keySeedHex,
    body: buildPylonRouteQueryBody(opts),
    timeoutMs: opts.timeoutMs ?? 15_000
  })

export const fetchPylonRouteTable = (
  opts: FetchPylonRouteTableOptions
): Promise<{
  readonly exitCode: number | null
  readonly json: PylonRouteTableResponse | null
  readonly stdout: string
  readonly stderr: string
}> => p2pClientRuntime.runPromise(fetchPylonRouteTableEffect(opts))

export const signPylonGossipRecord = (opts: {
  readonly hostBin: string
  readonly cwd: string
  readonly kind: "node-record" | "cache-affinity"
  readonly keySeedHex: string
  readonly seq: number
  readonly issuedAtMs: number
  readonly ttlMs?: number | undefined
  readonly hopRttMs?: number | undefined
  readonly model: string
  readonly tier?: PylonAtLevel | undefined
  readonly products?: ReadonlyArray<PylonPooledProductId> | undefined
  readonly pipelineId?: string | undefined
  readonly stageIndex?: number | undefined
  readonly stageCount?: number | undefined
  readonly saltHex?: string | undefined
  readonly prefixHashHex?: string | undefined
  readonly timeoutMs?: number | undefined
}): Promise<SignedPylonGossipEnvelope> => {
  let stderr = ""
  const effect = Effect.callback<SignedPylonGossipEnvelope, P2pClientError>((resume) => {
    const args = [
      "p2p",
      "sign-record",
      "--kind",
      opts.kind,
      "--key-seed-hex",
      opts.keySeedHex,
      "--seq",
      String(opts.seq),
      "--issued-at-ms",
      String(opts.issuedAtMs),
      "--ttl-ms",
      String(opts.ttlMs ?? 60_000),
      "--hop-rtt-ms",
      String(opts.hopRttMs ?? 12),
      "--model",
      opts.model
    ]
    if (opts.tier) args.push("--tier", opts.tier)
    if (opts.products && opts.products.length > 0) args.push("--products", opts.products.join(","))
    if (opts.pipelineId) args.push("--pipeline-id", opts.pipelineId)
    if (opts.stageIndex !== undefined) args.push("--stage-index", String(opts.stageIndex))
    if (opts.stageCount !== undefined) args.push("--stage-count", String(opts.stageCount))
    if (opts.saltHex) args.push("--salt-hex", opts.saltHex)
    if (opts.prefixHashHex) args.push("--prefix-hash-hex", opts.prefixHashHex)

    const proc = spawn(opts.hostBin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let settled = false
    proc.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8")
    })
    proc.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8")
    })
    proc.once("exit", (code) => {
      if (settled) return
      settled = true
      if (code !== 0) {
        resume(Effect.fail(new P2pClientError({ message: `sign-record exited ${String(code)}: ${stderr}` })))
        return
      }
      try {
        resume(Effect.succeed(JSON.parse(stdout.trim()) as SignedPylonGossipEnvelope))
      } catch (err) {
        resume(Effect.fail(new P2pClientError({ message: `sign-record invalid JSON (${String(err)}): ${stdout}` })))
      }
    })
    return Effect.sync(() => {
      if (!settled) {
        settled = true
        terminateChildSafely(proc)
      }
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(opts.timeoutMs ?? 15_000)),
    Effect.flatMap((opt) =>
      Option.isSome(opt)
        ? Effect.succeed(opt.value)
        : Effect.fail(new P2pClientError({ message: `sign-record timed out: ${stderr}` }))
    )
  )
  return p2pClientRuntime.runPromise(effect)
}
