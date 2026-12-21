import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { Duplex } from "node:stream"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  AuthorRoyaltySweeper,
  formatUtcPeriodIdFromSeconds
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import { verifyCapabilityReceiptJcs } from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  makeDeterministicX402RailDriver,
  X402ClearingBroker
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import { buildSignedNipExtStatusEvent } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import { ServerProcess, type PsionicSessionDriver } from "@openagentsinc/agent/server/index.ts"
import {
  generateNostrKeypair,
  signNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  DEFAULT_WALLET_SPEND_POLICY,
  evaluateSpendPolicy,
  type WalletReceiveResult,
  type WalletSendQuote,
  type WalletSendResult,
  type WalletSpendPolicy
} from "@openagentsinc/wallet"
import {
  NIP_ATIF_LINEAGE_KIND,
  NIP_ATIF_V1_SCHEMA,
  NIP_CAP_CLAIM_KIND,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  encodeNipAtifLineageV1Jcs,
  formatCapabilityProvenancePill,
  validateNipAtifLineageV1
} from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import { resolveCanonicalLocalPsionicEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { traceSellerCapabilities } from "../src/capabilities/traceSeller.live.ts"
import { walletCapabilities } from "../src/capabilities/wallet.live.ts"
import { computeDirectoryReleaseDigest } from "../src/plugins/blobStore.ts"
import { recordCuratedAtifLineage } from "../src/plugins/clearingRuntimeHooks.ts"
import { runPluginCliAsync } from "../src/plugins/cliController.ts"
import {
  installDefaultFirstPartyPlugin,
  listDefaultFirstPartyCatalog
} from "../src/plugins/defaultCatalog.ts"
import { mintVerifierNipXpAward } from "../src/plugins/eval/promotionGate.ts"
import { PluginEvalRunnerLayer, PluginEvalRunnerService } from "../src/plugins/eval/runner.ts"
import { loadPluginManifestFile } from "../src/plugins/manifest.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory,
  reconcilePlugins
} from "../src/plugins/reconciler.ts"
import { installRemoteSwarmPluginEffect } from "../src/plugins/swarmInstallPublish.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../src/tools/executeBatchTool.ts"
import {
  setPsionicWalletRuntimeForTesting,
  type PsionicWalletRuntime,
  type WalletRuntimeSnapshot
} from "../src/wallet/walletRuntime.ts"

const execFileAsync = promisify(execFile)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const REFERENCE_PLUGINS_ROOT = path.resolve(HERE, "../plugins/reference")
const TEST_ENDPOINT = resolveCanonicalLocalPsionicEndpoint("psionic-qwen4")!
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const FORBIDDEN_CRYPTO_UI_RE =
  /\b(sats?|msats?|millisatoshis?|bitcoin|btc|lightning|bolt11|lnbc|wallet|x402)\b/i

const tempDirs: Array<string> = []
const activeCleanups: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  setPsionicWalletRuntimeForTesting(undefined)
  delete process.env["PSIONIC_PLUGIN_REVOCATION_RELAYS"]
  delete process.env["OA_LIVE_NOSTR_PUBLISH"]
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Real RFC 6455 Loopback NIP-01 WebSocket Relay + Loopback Blossom HTTP Server
// ---------------------------------------------------------------------------

interface Nip01SubscriptionFilter {
  readonly ids?: ReadonlyArray<string> | undefined
  readonly authors?: ReadonlyArray<string> | undefined
  readonly kinds?: ReadonlyArray<number> | undefined
  readonly ["#d"]?: ReadonlyArray<string> | undefined
  readonly ["#a"]?: ReadonlyArray<string> | undefined
}

function eventMatchesNip01Filter(ev: SignedNostrEvent, f: Nip01SubscriptionFilter): boolean {
  if (Array.isArray(f.ids) && f.ids.length > 0 && !f.ids.includes(ev.id)) return false
  if (Array.isArray(f.authors) && f.authors.length > 0 && !f.authors.includes(ev.pubkey)) {
    return false
  }
  if (Array.isArray(f.kinds) && f.kinds.length > 0 && !f.kinds.includes(ev.kind)) return false
  for (const [k, v] of Object.entries(f)) {
    if (k.startsWith("#") && k.length > 1 && Array.isArray(v) && v.length > 0) {
      const tagName = k.slice(1)
      const vals = ev.tags
        .filter((t) => t[0] === tagName && typeof t[1] === "string")
        .map((t) => t[1]!)
      if (!v.some((want) => vals.includes(String(want)))) return false
    }
  }
  return true
}

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  const len = payload.byteLength
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload])
  }
  if (len < 65_536) {
    const hdr = Buffer.alloc(4)
    hdr[0] = 0x81
    hdr[1] = 126
    hdr.writeUInt16BE(len, 2)
    return Buffer.concat([hdr, payload])
  }
  const hdr = Buffer.alloc(10)
  hdr[0] = 0x81
  hdr[1] = 127
  hdr.writeBigUInt64BE(BigInt(len), 2)
  return Buffer.concat([hdr, payload])
}

async function startLoopbackNip01Relay(): Promise<{
  readonly relayUrl: string
  readonly events: Array<SignedNostrEvent>
  readonly broadcastEvent: (ev: SignedNostrEvent) => void
  readonly close: () => Promise<void>
}> {
  const events: Array<SignedNostrEvent> = []
  interface ClientConn {
    readonly socket: Duplex
    readonly subs: Map<string, ReadonlyArray<Nip01SubscriptionFilter>>
  }
  const clients = new Set<ClientConn>()

  const sendJson = (socket: Duplex, msg: unknown): void => {
    if (!socket.destroyed && socket.writable) {
      socket.write(encodeWsTextFrame(JSON.stringify(msg)))
    }
  }

  const broadcastEvent = (ev: SignedNostrEvent): void => {
    events.push(ev)
    for (const client of clients) {
      for (const [subId, filters] of client.subs.entries()) {
        if (filters.length === 0 || filters.some((f) => eventMatchesNip01Filter(ev, f))) {
          sendJson(client.socket, ["EVENT", subId, ev])
        }
      }
    }
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(426)
    res.end("Upgrade Required")
  })

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"]
    if (typeof key !== "string") {
      socket.destroy()
      return
    }
    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64")
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n"
      ].join("\r\n")
    )

    const client: ClientConn = { socket, subs: new Map() }
    clients.add(client)
    let rxBuf = Buffer.alloc(0)

    const drainFrames = (): void => {
      while (rxBuf.byteLength >= 2) {
        const b0 = rxBuf[0]!
        const b1 = rxBuf[1]!
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2
        if (payloadLen === 126) {
          if (rxBuf.byteLength < 4) return
          payloadLen = rxBuf.readUInt16BE(2)
          offset = 4
        } else if (payloadLen === 127) {
          if (rxBuf.byteLength < 10) return
          payloadLen = Number(rxBuf.readBigUInt64BE(2))
          offset = 10
        }
        const maskOffset = offset
        if (masked) offset += 4
        if (rxBuf.byteLength < offset + payloadLen) return

        const payload = Buffer.from(rxBuf.subarray(offset, offset + payloadLen))
        if (masked) {
          const mask = rxBuf.subarray(maskOffset, maskOffset + 4)
          for (let i = 0; i < payload.byteLength; i += 1) {
            payload[i] = payload[i]! ^ mask[i % 4]!
          }
        }
        rxBuf = rxBuf.subarray(offset + payloadLen)

        if (opcode === 0x08) {
          socket.end(Buffer.from([0x88, 0x00]))
          clients.delete(client)
          return
        }
        if (opcode === 0x09) {
          socket.write(Buffer.concat([Buffer.from([0x8a, payload.byteLength]), payload]))
          continue
        }
        if (opcode !== 0x01) continue

        try {
          const parsed: unknown = JSON.parse(payload.toString("utf8"))
          if (!Array.isArray(parsed) || typeof parsed[0] !== "string") continue
          const verb = parsed[0]
          if (verb === "EVENT" && parsed[1] && typeof parsed[1] === "object") {
            const ev = parsed[1] as SignedNostrEvent
            broadcastEvent(ev)
            sendJson(socket, ["OK", ev.id, true, ""])
          } else if (verb === "REQ" && typeof parsed[1] === "string") {
            const subId = parsed[1]
            const filters = parsed
              .slice(2)
              .filter((x): x is Nip01SubscriptionFilter => typeof x === "object" && x !== null)
            client.subs.set(subId, filters)
            for (const ev of events) {
              if (filters.length === 0 || filters.some((f) => eventMatchesNip01Filter(ev, f))) {
                sendJson(socket, ["EVENT", subId, ev])
              }
            }
            sendJson(socket, ["EOSE", subId])
          } else if (verb === "CLOSE" && typeof parsed[1] === "string") {
            client.subs.delete(parsed[1])
          }
        } catch {
          // Ignore malformed frame
        }
      }
    }

    socket.on("data", (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      drainFrames()
    })
    socket.on("close", () => clients.delete(client))
    socket.on("error", () => clients.delete(client))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port

  return {
    relayUrl: `ws://127.0.0.1:${port}`,
    events,
    broadcastEvent,
    close: async () => {
      for (const c of clients) c.socket.destroy()
      clients.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

async function startLoopbackBlossomServer(): Promise<{
  readonly baseUrl: string
  readonly blobs: Map<string, Buffer>
  readonly close: () => Promise<void>
}> {
  const blobs = new Map<string, Buffer>()
  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/"
    if (
      (req.method === "PUT" || req.method === "POST") &&
      (urlPath === "/upload" || /^\/[0-9a-f]{64}$/i.test(urlPath))
    ) {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const buf = Buffer.concat(chunks)
        const digest = sha256Hex(buf)
        blobs.set(digest, buf)
        const port = (server.address() as { port: number }).port
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            sha256: digest,
            size: buf.byteLength,
            url: `http://127.0.0.1:${port}/${digest}`
          })
        )
      })
      return
    }
    if (req.method === "GET") {
      const key = urlPath.replace(/^\/+/, "").toLowerCase()
      const found = blobs.get(key)
      if (!found) {
        res.writeHead(404)
        res.end("not found")
        return
      }
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(found.byteLength)
      })
      res.end(found)
      return
    }
    res.writeHead(405)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    blobs,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function createPolicyWalletRuntime(initialPolicy?: Partial<WalletSpendPolicy>): {
  readonly runtime: PsionicWalletRuntime
  readonly setPolicy: (patch: Partial<WalletSpendPolicy>) => void
} {
  let policy: WalletSpendPolicy = {
    ...DEFAULT_WALLET_SPEND_POLICY,
    autoApproveMaxSats: 10,
    maxSingleSendSats: 15,
    dailySpendLimitSats: 100,
    ...initialPolicy
  }
  const listeners = new Set<(snap: WalletRuntimeSnapshot) => void>()
  const getSnapshot = (): WalletRuntimeSnapshot => ({
    initialized: true,
    connected: true,
    network: "mainnet",
    balanceSats: 50_000,
    sparkAddress: "spark1pgss9hf302s89vg4ntwrtestaddress",
    npub: "npub1fhccvl4axeuvxj7testnpub",
    pubkeyHex: "ab".repeat(32),
    storageBackend: "file",
    lastSyncedAtMs: 1_798_000_000_000,
    policy,
    spentLast24hSats: 0,
    remainingDailySats: policy.dailySpendLimitSats,
    loading: false,
    storageDir: "/tmp/psionic-wallet-tc06"
  })
  const emit = (): void => {
    const snap = getSnapshot()
    for (const listener of [...listeners]) {
      listener(snap)
    }
  }
  const runtime: PsionicWalletRuntime = {
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getBadgeText: () => "₿ 50,000 sats",
    refresh: async () => getSnapshot(),
    createWallet: async () => ({
      snapshot: getSnapshot(),
      mnemonic:
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      newlyCreated: false
    }),
    importWallet: async () => getSnapshot(),
    revealMnemonic: async () =>
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    receive: async (req): Promise<WalletReceiveResult> => ({
      method: req.method,
      paymentRequest: "lnbc10u1p0testinvoice",
      feeSats: 0,
      amountSats: req.amountSats
    }),
    prepareSend: async (opts): Promise<WalletSendQuote> => {
      const amount = opts.amountSats ?? 6
      const policyEvaluation = await Effect.runPromise(
        evaluateSpendPolicy({
          policyFile: { schemaVersion: 1, policy, ledger: [] },
          amountSats: amount,
          isOnchain: false,
          source: opts.source ?? "agent_tool"
        })
      )
      return {
        destination: opts.destination,
        destinationKind: "bolt11",
        amountSats: amount,
        feeSats: 0,
        totalSats: amount,
        isOnchain: false,
        policyEvaluation
      }
    },
    send: async (opts): Promise<WalletSendResult> => ({
      paymentId: "11".repeat(32),
      destinationKind: "bolt11",
      amountSats: opts.amountSats ?? 6,
      feeSats: 0,
      status: "completed",
      idempotencyKey: opts.idempotencyKey ?? "idem-1",
      balanceAfterSats: 50_000 - (opts.amountSats ?? 6)
    }),
    listPayments: async () => [],
    listUnclaimedDeposits: async () => [],
    claimDeposits: async () => ({ claimed: [], failed: [], claimedSats: 0 }),
    getPolicy: () => policy,
    updatePolicy: (patch) => {
      policy = { ...policy, ...patch }
      emit()
      return policy
    },
    disconnect: async () => {}
  }
  return {
    runtime,
    setPolicy: (patch) => {
      runtime.updatePolicy(patch)
    }
  }
}

describe("Wave 3 TC-06 (#14959) — Live Reference Economy, Nostr 3184/3185 Swarm & 3-Trainer Gym E2E", () => {
  it("publishes kind:3184 + Blossom/BEP-52 over loopback relay, installs into blob store, gates external relays on OA_LIVE_NOSTR_PUBLISH=1, and pushes live kind:3185 eviction across ModWorker, CliShimBroker, and LastHopProxy", async () => {
    const relay = await startLoopbackNip01Relay()
    activeCleanups.push(() => relay.close())
    const blossom = await startLoopbackBlossomServer()
    activeCleanups.push(() => blossom.close())

    const tmpRoot = makeTempDir("tc06-e2e-swarm-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "workspace")
    fs.mkdirSync(wsDir, { recursive: true })

    const pgRefDir = path.join(REFERENCE_PLUGINS_ROOT, "postgres-k8s-ops")
    const author = generateNostrKeypair()

    // 1. External public relay broadcast is refused without OA_LIVE_NOSTR_PUBLISH=1
    const blockedStdout: Array<string> = []
    const blockedStderr: Array<string> = []
    const blockedCode = await runPluginCliAsync(
      ["plugin", "publish", pgRefDir, "--relay", "wss://relay.damus.io", "--json"],
      {
        cwd: wsDir,
        homeDir,
        writeStdout: (s) => blockedStdout.push(s),
        writeStderr: (s) => blockedStderr.push(s)
      }
    )
    expect(blockedCode).toBe(1)
    expect(blockedStdout.join("") + blockedStderr.join("")).toContain("OA_LIVE_NOSTR_PUBLISH=1")

    // 2. Publish `openagents/postgres-k8s-ops` to loopback NIP-01 relay + loopback Blossom
    const pubOut: Array<string> = []
    const pubErr: Array<string> = []
    const pubCode = await runPluginCliAsync(
      [
        "plugin",
        "publish",
        pgRefDir,
        "--relay",
        relay.relayUrl,
        "--blossom",
        blossom.baseUrl,
        "--json"
      ],
      {
        cwd: wsDir,
        homeDir,
        swarmOptions: {
          nostrPrivateKeyHex: author.privateKeyHex
        },
        writeStdout: (s) => pubOut.push(s),
        writeStderr: (s) => pubErr.push(s)
      }
    )
    expect(pubCode, pubOut.join("") + pubErr.join("")).toBe(0)
    const pubJson = JSON.parse(pubOut.join("")) as {
      readonly ok: boolean
      readonly pluginId: string
      readonly nipExtCoord: string
      readonly archiveReleaseDigest: string
      readonly directoryReleaseDigest: string
      readonly bep52PiecesRoot: string
    }
    expect(pubJson.ok).toBe(true)
    expect(pubJson.pluginId).toBe("openagents/postgres-k8s-ops")
    expect(pubJson.nipExtCoord).toBe(`3184:${author.pubkeyHex}:openagents__postgres-k8s-ops`)
    expect(relay.events.some((e) => e.kind === 3184 && e.pubkey === author.pubkeyHex)).toBe(true)
    expect(relay.events.some((e) => e.kind === 2003 && e.pubkey === author.pubkeyHex)).toBe(true)
    expect(blossom.blobs.has(pubJson.archiveReleaseDigest)).toBe(true)

    // 3. Install via `psi plugin install nostr:3184:...` from loopback relay + Blossom
    const instOut: Array<string> = []
    const instErr: Array<string> = []
    const instCode = await runPluginCliAsync(
      [
        "plugin",
        "install",
        `nostr:${pubJson.nipExtCoord}`,
        "--relay",
        relay.relayUrl,
        "--blossom",
        blossom.baseUrl,
        "--json"
      ],
      {
        cwd: wsDir,
        homeDir,
        writeStdout: (s) => instOut.push(s),
        writeStderr: (s) => instErr.push(s)
      }
    )
    expect(instCode, instErr.join("")).toBe(0)
    const instJson = JSON.parse(instOut.join("")) as {
      readonly ok: boolean
      readonly sourceKind: string
      readonly snapshot: {
        readonly pluginId: string
        readonly releaseDigest: string
        readonly nipExtCoord: string
      }
    }
    expect(instJson.ok).toBe(true)
    expect(instJson.sourceKind).toBe("blossom_http")
    expect(instJson.snapshot.pluginId).toBe("openagents/postgres-k8s-ops")
    expect(instJson.snapshot.releaseDigest).toBe(pubJson.directoryReleaseDigest)
    expect(instJson.snapshot.nipExtCoord).toBe(pubJson.nipExtCoord)

    // Also prove CLI `blossom://<digest> --expected-signer` and `bep52://<root>@<digest>` + `reconcilePlugins`/`approvePluginCapability` WITHOUT injecting `signedNipExtEvent`!
    const pgManifest = loadPluginManifestFile(path.join(pgRefDir, "openagents-plugin.json"))
    const blossomOnlyHome = path.join(tmpRoot, "blossom-direct-home")
    const blossomOut: Array<string> = []
    const blossomErr: Array<string> = []
    const blossomCliExit = await runPluginCliAsync(
      [
        "plugin",
        "install",
        `blossom://${pubJson.archiveReleaseDigest}`,
        "--blossom",
        blossom.baseUrl,
        "--expected-signer",
        pgManifest.signerPubkey!,
        "--json"
      ],
      {
        cwd: wsDir,
        homeDir: blossomOnlyHome,
        writeStdout: (s) => blossomOut.push(s),
        writeStderr: (s) => blossomErr.push(s)
      }
    )
    expect(blossomCliExit, blossomErr.join("")).toBe(0)
    const reconciledBlossom = reconcilePlugins({ homeDir: blossomOnlyHome })
    const blossomEntry = reconciledBlossom.entries.find(
      (e) => e.snapshot.pluginId === "openagents/postgres-k8s-ops"
    )
    expect(blossomEntry?.integrityOk).toBe(true)
    approvePluginCapability("openagents/postgres-k8s-ops:mod:postgres-k8s-mod", {
      homeDir: blossomOnlyHome
    })

    // Also prove BEP-52 peer transfer fallback when Blossom HTTP mirror is offline (503) without `signedNipExtEvent`
    const bep52Home = path.join(tmpRoot, "bep52-home")
    const rawArchiveBytes = blossom.blobs.get(pubJson.archiveReleaseDigest)!
    const offlineHttp = HttpClient.make((req) =>
      Effect.succeed(HttpClientResponse.fromWeb(req, new Response("offline", { status: 503 })))
    )
    const bep52Installed = await Effect.runPromise(
      installRemoteSwarmPluginEffect(
        `bep52://${pubJson.bep52PiecesRoot}@${pubJson.archiveReleaseDigest}`,
        {
          homeDir: bep52Home,
          pluginsRootDir: path.join(bep52Home, ".psionic-plugins"),
          expectedEd25519SignerPubkey: pgManifest.signerPubkey!,
          httpClient: offlineHttp,
          swarmPeerDriver: {
            downloadFromSwarmPeer: () => new Uint8Array(rawArchiveBytes)
          }
        }
      )
    )
    expect(bep52Installed.verifiedArchive.sourceKind).toBe("bep52_swarm_peer")
    expect(bep52Installed.installed.snapshot.releaseDigest).toBe(pubJson.directoryReleaseDigest)
    const reconciledBep52 = reconcilePlugins({
      homeDir: bep52Home,
      pluginsRootDir: path.join(bep52Home, ".psionic-plugins")
    })
    expect(
      reconciledBep52.entries.find((e) => e.snapshot.pluginId === "openagents/postgres-k8s-ops")
        ?.integrityOk
    ).toBe(true)
    approvePluginCapability("openagents/postgres-k8s-ops:mod:postgres-k8s-mod", {
      homeDir: bep52Home,
      pluginsRootDir: path.join(bep52Home, ".psionic-plugins")
    })

    // 4. Enable + approve installed `postgres-k8s-ops` and verify 0 idle HTTP polling when unconfigured
    setHostPluginEnablement(
      { pluginId: "openagents/postgres-k8s-ops", scope: "admin", enabled: true },
      { homeDir }
    )
    approvePluginCapability("openagents/postgres-k8s-ops:mod:postgres-k8s-mod", {
      homeDir
    })
    approvePluginCapability("openagents/postgres-k8s-ops:cli-shim:kubectl-ro", {
      homeDir
    })
    approvePluginCapability("openagents/postgres-k8s-ops:cli-shim:psql-ro", {
      homeDir
    })

    const pgUpstreamRequests: Array<{ readonly url: string; readonly body: string }> = []
    const pgUpstream = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        pgUpstreamRequests.push({
          url: req.url ?? "/",
          body: Buffer.concat(chunks).toString("utf8")
        })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ planRows: 4, executionTimeMs: 0.42 }))
      })
    })
    await new Promise<void>((resolve) => pgUpstream.listen(0, "127.0.0.1", () => resolve()))
    activeCleanups.push(() => new Promise<void>((resolve) => pgUpstream.close(() => resolve())))
    const pgPort = (pgUpstream.address() as { port: number }).port

    // Unconfigured session: 0 active WebSocket relay connections and 0 HTTP polls
    const idleSession = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      wsDir,
      undefined,
      { homeDir }
    )
    activeCleanups.push(() => idleSession.disposeTasks())
    expect(idleSession.getPluginRuntime().getRevocationSubscriber().isRunning()).toBe(false)
    expect(idleSession.getPluginRuntime().getRevocationSubscriber().hasActivePollTimer()).toBe(
      false
    )

    // Configured live session with `PSIONIC_PLUGIN_REVOCATION_RELAYS` pointing at loopback relay
    process.env["PSIONIC_PLUGIN_REVOCATION_RELAYS"] = relay.relayUrl
    const liveSession = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      wsDir,
      undefined,
      {
        homeDir,
        permissionMode: "bypassPermissions",
        credentialVault: {
          allowPlainHttpTargets: true,
          allowedHosts: ["127.0.0.1", "localhost"],
          proxyOptions: {
            allowedPrivateIpsForTests: ["127.0.0.1"]
          },
          pluginUpstreams: [
            {
              pluginId: "openagents/postgres-k8s-ops",
              upstreamUrl: `http://127.0.0.1:${pgPort}/pg-diag`
            }
          ]
        }
      }
    )
    activeCleanups.push(() => liveSession.disposeTasks())
    liveSession.setCodeModeEnabled(true)

    expect(liveSession.getPluginRuntime().getRevocationSubscriber().isRunning()).toBe(true)
    expect(liveSession.getPluginRuntime().getRevocationSubscriber().hasActivePollTimer()).toBe(
      false
    )

    // Execute live `pg_diagnose_query` through `/mcp/up/openagents/postgres-k8s-ops` + CLI shim
    const batchTool = liveSession.getTools().find((t) => t.name === EXECUTE_BATCH_TOOL_NAME)!
    const diagRes = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: 'return await tools.openagents.pg_diagnose_query({ profileId: "prod-ro", sql: "SELECT id FROM ledger_entries LIMIT 5" });'
        }),
        { cwd: wsDir, sessionId: liveSession.getSessionId(), agentId: liveSession.getAgentId() }
      )
    )
    expect(diagRes.ok, diagRes.content).toBe(true)
    const diagPayload = JSON.parse(diagRes.content) as Record<string, unknown>
    expect(diagPayload["liveUpstream"]).toBe(true)
    expect(diagPayload["planRows"]).toBe(4)
    expect(diagPayload["rawCredentialsInChildEnv"]).toBe(0)
    expect(pgUpstreamRequests).toHaveLength(1)

    const shimBroker = await liveSession.getPluginRuntime().ensureCliShimBroker()
    expect(fs.existsSync(path.join(shimBroker.shimDir, "kubectl"))).toBe(true)
    expect(fs.existsSync(path.join(shimBroker.shimDir, "psql-ro"))).toBe(true)

    const shimPathEnv = { PATH: shimBroker.prependToPath(process.env["PATH"] ?? "") }
    const preRevokeKubectl = await execFileAsync(
      "/bin/sh",
      ["-c", "kubectl get pods -n production < /dev/null"],
      { cwd: wsDir, env: shimPathEnv }
    )
    expect(JSON.parse(preRevokeKubectl.stdout.trim())).toMatchObject({
      ok: true,
      orchestrator: "kubernetes",
      namespace: "production",
      resource: "pods",
      liveUpstream: true
    })
    const preRevokePsql = await execFileAsync(
      "/bin/sh",
      ["-c", 'psql-ro explain "SELECT id FROM ledger_entries LIMIT 5" < /dev/null'],
      { cwd: wsDir, env: shimPathEnv }
    )
    expect(JSON.parse(preRevokePsql.stdout.trim())).toMatchObject({
      ok: true,
      engine: "postgres",
      mode: "read_only_explain",
      liveUpstream: true
    })
    expect(pgUpstreamRequests).toHaveLength(3)

    // Disallowed destructive subcommands (`kubectl delete`, `psql-ro -c`) fail closed BEFORE revocation
    await expect(
      execFileAsync("/bin/sh", ["-c", "kubectl delete pod api-0 < /dev/null"], {
        cwd: wsDir,
        env: shimPathEnv
      })
    ).rejects.toThrow()
    await expect(
      execFileAsync("/bin/sh", ["-c", 'psql-ro -c "DELETE FROM ledger_entries" < /dev/null'], {
        cwd: wsDir,
        env: shimPathEnv
      })
    ).rejects.toThrow()
    expect(shimBroker.getMetrics().deniedSubcommandInvocations).toBeGreaterThanOrEqual(2)

    // Give WebSocket subscription 50ms to finish REQ/EOSE handshake before live push
    await new Promise<void>((resolve) => setTimeout(resolve, 60))

    // 5. Broadcast live author-signed `kind:3185` revocation over the loopback WebSocket relay!
    const revokeBundle = buildSignedNipExtStatusEvent({
      signerPrivateKeyHex: author.privateKeyHex,
      createdAt: Math.floor(Date.now() / 1_000) + 10,
      pluginId: "openagents/postgres-k8s-ops",
      releaseDigest: pubJson.directoryReleaseDigest,
      status: "revoked",
      reason: "Compromised upstream profile rotation",
      authorityRole: "author"
    })
    relay.broadcastEvent(revokeBundle.nostrEvent)

    // Wait briefly for async WebSocket push frame delivery & eviction Effect completion
    const deadline = Date.now() + 2_000
    while (
      !liveSession
        .getPluginRuntime()
        .getRevocationSubscriber()
        .isPluginReleaseBlocked("openagents/postgres-k8s-ops", pubJson.directoryReleaseDigest) &&
      Date.now() < deadline
    ) {
      await new Promise<void>((resolve) => setTimeout(resolve, 20))
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 40))

    expect(
      liveSession
        .getPluginRuntime()
        .getRevocationSubscriber()
        .isPluginReleaseBlocked("openagents/postgres-k8s-ops", pubJson.directoryReleaseDigest)
    ).toBe(true)

    // Verify ModWorkerSupervisor + capability execution is immediately evicted
    const postRevokeBatch = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: 'return await tools.openagents.pg_diagnose_query({ profileId: "prod-ro", sql: "SELECT 1" });'
        }),
        { cwd: wsDir, sessionId: liveSession.getSessionId(), agentId: liveSession.getAgentId() }
      )
    )
    expect(postRevokeBatch.ok).toBe(false)

    // Verify PluginCliShimBroker immediately revoked `kubectl` & `psql-ro` shims and fails closed on invocation
    expect(shimBroker.listShims().some((s) => s.pluginId === "openagents/postgres-k8s-ops")).toBe(
      false
    )
    await expect(
      execFileAsync("/bin/sh", ["-c", "kubectl get pods -n production < /dev/null"], {
        cwd: wsDir,
        env: shimPathEnv
      })
    ).rejects.toThrow()
    await expect(
      execFileAsync(
        "/bin/sh",
        ["-c", 'psql-ro explain "SELECT id FROM ledger_entries LIMIT 5" < /dev/null'],
        { cwd: wsDir, env: shimPathEnv }
      )
    ).rejects.toThrow()

    // Verify LastHopCredentialProxy `/mcp/up/openagents/postgres-k8s-ops` fails closed with 403 `plugin_upstream_revoked`
    const proxyHandle = liveSession.getCredentialVault().getLastHopProxy()!
    const postRevokeHttp = await fetch(
      `${proxyHandle.baseUrl}/mcp/up/openagents/postgres-k8s-ops`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ probe: true })
      }
    )
    expect(postRevokeHttp.status).toBe(403)
    const postRevokeJson = (await postRevokeHttp.json()) as { error?: string }
    expect(postRevokeJson.error).toBe("plugin_upstream_revoked")
  }, 45_000)

  it("runs 3-trainer PluginEvalRunnerService reproduction + disjoint heldout validation -> promotes NIP-CAP (30180) into persisted defaultCatalog and enforces NIP-XP non-convertibility", async () => {
    const tmpRoot = makeTempDir("tc06-e2e-gym-")
    const homeDir = path.join(tmpRoot, "home")
    const pluginsRootDir = path.join(homeDir, ".psionic-plugins")
    const drDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")

    // 1. Verify NIP-XP non-convertibility gate rejects forged convertible XP before persisting
    const badXpCheck = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PluginEvalRunnerService
        return yield* Effect.result(
          svc.promoteToDefaults(citeDir, {
            homeDir,
            pluginsRootDir,
            extraXpAwards: [
              {
                ...mintVerifierNipXpAward({
                  issuerPubkey: generateNostrKeypair().pubkeyHex,
                  recipientPubkey: generateNostrKeypair().pubkeyHex,
                  created_at: 1_798_100_000,
                  awardKind: "eval-check",
                  targetEventId: "aa".repeat(32)
                }).award,
                convertible: true
              }
            ]
          })
        )
      }).pipe(Effect.provide(PluginEvalRunnerLayer))
    )
    expect(badXpCheck._tag).toBe("Failure")
    if (badXpCheck._tag === "Failure") {
      expect(badXpCheck.failure._tag).toBe("PromotionGateRejectedError")
    }

    // 2. Promote `openagents/citation-graph-index` via `PluginEvalRunnerService.promoteToDefaults`
    const citePromo = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PluginEvalRunnerService
        return yield* svc.promoteToDefaults(citeDir, {
          homeDir,
          pluginsRootDir,
          createdAtSec: 1_798_200_000
        })
      }).pipe(Effect.provide(PluginEvalRunnerLayer))
    )
    expect(citePromo.ok).toBe(true)
    expect(citePromo.policySlug).toBe(PSIONIC_DEFAULTS_POLICY_SLUG)
    expect(citePromo.claim.kind).toBe(NIP_CAP_CLAIM_KIND)
    expect(citePromo.trainerChecks).toHaveLength(3)
    expect(new Set(citePromo.promotion.verifiedTrainerPubkeys).size).toBe(3)
    expect(citePromo.primaryEval.receipt.reach.wald.ci95Lower).toBeGreaterThan(0)
    expect(citePromo.heldoutEval.receipt.created_at).toBeGreaterThan(citePromo.claim.created_at)
    expect(citePromo.heldoutEval.suiteDigest).not.toBe(citePromo.primaryEval.suiteDigest)
    expect(citePromo.verifierSettlements.every((s) => s.parityVerified)).toBe(true)
    expect(citePromo.xpAwards.every((xp) => xp.monetaryValueAlwaysZero === 0)).toBe(true)
    expect(citePromo.promotion.xpSeparationVerified).toBe(true)

    // 3. Promote `openagents/deep-research-x402` via CLI `psi plugin promote <dir> --json`
    const cliOut: Array<string> = []
    const cliErr: Array<string> = []
    const promoExit = await runPluginCliAsync(["plugin", "promote", drDir, "--json"], {
      cwd: tmpRoot,
      homeDir,
      pluginsRootDir,
      writeStdout: (s) => cliOut.push(s),
      writeStderr: (s) => cliErr.push(s)
    })
    expect(promoExit, cliErr.join("")).toBe(0)
    const promoJson = JSON.parse(cliOut.join("")) as {
      readonly ok: boolean
      readonly pluginId: string
      readonly promotion: { readonly verifiedTrainerPubkeys: ReadonlyArray<string> }
      readonly persistedRecord: { readonly nipCapCoord: string }
    }
    expect(promoJson.ok).toBe(true)
    expect(promoJson.pluginId).toBe("openagents/deep-research-x402")
    expect(promoJson.persistedRecord.nipCapCoord).toMatch(
      /^30180:[0-9a-f]{64}:openagents__deep-research-x402$/
    )
    expect(promoJson.promotion.verifiedTrainerPubkeys).toHaveLength(3)

    // 4. Verify `defaultCatalog.ts` hydrates BOTH promoted `NIP-CAP` (`30180`) plugins and installs them
    const catalog = listDefaultFirstPartyCatalog({ homeDir, pluginsRootDir })
    const catalogIds = catalog.map((c) => c.pluginId)
    expect(catalogIds).toContain("openagents/citation-graph-index")
    expect(catalogIds).toContain("openagents/deep-research-x402")

    const drEntry = catalog.find((c) => c.pluginId === "openagents/deep-research-x402")!
    expect(drEntry.snapshot.evalClaimCoord).toBe(promoJson.persistedRecord.nipCapCoord)

    const installedFromCatalog = installDefaultFirstPartyPlugin("openagents/deep-research-x402", {
      homeDir,
      pluginsRootDir
    })
    expect(installedFromCatalog.snapshot.pluginId).toBe("openagents/deep-research-x402")
    expect(installedFromCatalog.snapshot.evalClaimCoord).toBe(promoJson.persistedRecord.nipCapCoord)
  }, 45_000)

  it("executes live ChatSession x402 clearing within WalletSpendPolicyCard caps, 2-hop citation + ATIF (3198) royalty sweep, $0.006 turn provenance, and automatic failed_before_answer zero-loss refunds on both 500 and abort/malformed JSON", async () => {
    expect(walletCapabilities.walletEnabled).toBe(true)
    expect(traceSellerCapabilities.traceSellerEnabled).toBe(true)

    const walletHarness = createPolicyWalletRuntime({
      autoApproveMaxSats: 10, // 10,000 usd_micros per turn
      maxSingleSendSats: 15, // 15,000 msat per call
      dailySpendLimitSats: 100
    })
    setPsionicWalletRuntimeForTesting(walletHarness.runtime)

    const tmpRoot = makeTempDir("tc06-e2e-clearing-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "workspace")
    fs.mkdirSync(wsDir, { recursive: true })

    const alice = generateNostrKeypair()
    const dave = generateNostrKeypair()
    const drSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    const omniSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "omni-channel-bridge")
    const cdpSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "browser-cdp")
    const linearSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "linear-github-ops")

    // Install & approve reference plugins in local host ledger (all 6 reference plugins covered across this E2E suite!)
    for (const [srcDir, modId] of [
      [citeSourceDir, "citation-graph-mod"],
      [drSourceDir, "deep-research-mod"],
      [omniSourceDir, "omni-bridge-mod"],
      [cdpSourceDir, "browser-cdp-mod"],
      [linearSourceDir, "linear-github-mod"]
    ] as const) {
      const inst = installPluginFromDirectory(srcDir, { homeDir })
      setHostPluginEnablement(
        { pluginId: inst.snapshot.pluginId, scope: "admin", enabled: true },
        { homeDir }
      )
      approvePluginCapability(`${inst.snapshot.pluginId}:mod:${modId}`, { homeDir })
    }

    const drDigest = computeDirectoryReleaseDigest(drSourceDir).releaseDigest
    const drManifest = loadPluginManifestFile(path.join(drSourceDir, "openagents-plugin.json"))
    const citeManifest = loadPluginManifestFile(path.join(citeSourceDir, "openagents-plugin.json"))
    const bobPubkey = drManifest.dependencies![0]!.authorPubkey
    const atifContributorPubkey = drManifest.dependencies![1]!.authorPubkey

    // Register a real signed NIP-ATIF (`kind:3198`) lineage record via `traceSeller` runtime hook
    // so `sessionClearingBridge` (`traceSellerCapabilities.traceSellerEnabled`) registers it in `X402ClearingBroker`!
    const atifNostrEv = signNostrEvent(
      {
        pubkey: dave.pubkeyHex,
        created_at: 1_798_300_000,
        kind: NIP_ATIF_LINEAGE_KIND,
        tags: [["d", "trace-distill-root"]],
        content: "atif"
      },
      dave.privateKeyHex
    )
    const atifRecord = validateNipAtifLineageV1({
      schema: NIP_ATIF_V1_SCHEMA,
      kind: NIP_ATIF_LINEAGE_KIND,
      eventId: atifNostrEv.id,
      pubkey: dave.pubkeyHex,
      created_at: 1_798_300_000,
      trajectoryId: "trace-distill-root",
      atifVersion: "ATIF-v2.0",
      artifactDigest: drManifest.dependencies![1]!.releaseDigest,
      stepsDigest: "cc".repeat(32),
      contributorPubkey: atifContributorPubkey,
      doNotCaptureStripped: true,
      secretsScrubbed: true,
      pathsAnonymized: true,
      distilledPluginId: "openagents/deep-research-x402",
      distilledReleaseDigest: drDigest,
      derivation: { kind: "redacted", sourceDigest: "cc".repeat(32) }
    })
    expect(encodeNipAtifLineageV1Jcs(atifRecord)).toContain('"trajectoryId":"trace-distill-root"')
    recordCuratedAtifLineage(atifRecord)

    // Loopback HTTP `402` server for `deep-research-x402` + loopback servers for `omni-channel-bridge` & `browser-cdp`
    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 50_000,
      railDriver: rail.driver,
      royaltySweeper: sweeper,
      signerPrivateKeyHex: alice.privateKeyHex
    })

    type RetryMode = "serve_200" | "status_500" | "abort_socket" | "malformed_dup_key_json"
    let retryMode: RetryMode = "serve_200"
    let preimageCounter = 1
    let drServerPort = 0

    const drServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const bodyBuf = Buffer.concat(chunks)
        const paymentProof = String(req.headers["x-payment"] ?? "")
        if (!paymentProof) {
          const targetUrl = `http://127.0.0.1:${drServerPort}${req.url ?? "/"}`
          const reqDigest = crypto
            .createHash("sha256")
            .update(req.method ?? "POST")
            .update("\0")
            .update(targetUrl)
            .update("\0")
            .update(bodyBuf)
            .digest("hex")
          const preimageHex = preimageCounter.toString(16).padStart(64, "0")
          preimageCounter += 1
          const { challengeHeader } = rail.issueChallengeForPreimage(preimageHex, {
            releaseDigest: drDigest,
            requestDigest: reqDigest,
            quotedMsat: 6_000,
            quotedUsdMicros: 6_000
          })
          res.writeHead(402, {
            "www-authenticate": challengeHeader,
            "content-type": "application/json"
          })
          res.end(
            JSON.stringify({ error: "payment_required", priceMsat: 6_000, priceUsdMicros: 6_000 })
          )
          return
        }

        if (retryMode === "status_500") {
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "upstream_synthesis_crash" }))
          return
        }
        if (retryMode === "abort_socket") {
          req.socket.destroy()
          return
        }
        if (retryMode === "malformed_dup_key_json") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end('{"ok":true,"ok":false}')
          return
        }

        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            synthesisSummary: "Verified Hamilton BigInt msat conservation across 2-hop ATIF DAG."
          })
        )
      })
    })
    await new Promise<void>((resolve) => drServer.listen(0, "127.0.0.1", () => resolve()))
    activeCleanups.push(() => new Promise<void>((resolve) => drServer.close(() => resolve())))
    drServerPort = (drServer.address() as { port: number }).port

    // Real loopback `ServerProcess` (`SessionHost` typed RPC over `/mcp`) authenticated by `SessionNonceSecretVault` token!
    const sessionHostToken = "mock-slack-vault-token-778899"
    const sessionHostPrompts: Array<{ readonly sessionID: string; readonly prompt: string }> = []
    const sessionHostDriver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.succeed({
          getTitle: () => ctx.request.title ?? `Channel ${ctx.sessionID}`,
          getModel: () => "local/pq4a",
          getProvider: () => "psionic-pq4a",
          getBaseUrl: () => "http://127.0.0.1:8093/v1",
          getPermissionMode: () => "bypassPermissions",
          runTurn: (turnCtx) =>
            Effect.sync(() => {
              sessionHostPrompts.push({
                sessionID: turnCtx.sessionID,
                prompt: turnCtx.prompt
              })
              return {
                text: `routed:${turnCtx.prompt}`,
                usage: { inputTokens: 12, outputTokens: 6 }
              }
            })
        })
    }
    const serverScope = Effect.runSync(Scope.make())
    const startedSessionHost = await Effect.runPromise(
      ServerProcess.start({
        hostname: "127.0.0.1",
        port: 0,
        token: sessionHostToken,
        serviceFile: false,
        sanitizeEnv: false,
        defaultDirectory: wsDir,
        driver: sessionHostDriver
      }).pipe(Scope.provide(serverScope))
    )
    activeCleanups.push(() => Effect.runPromise(Scope.close(serverScope, Exit.void)))
    const omniPort = startedSessionHost.registration.port

    const linearUpstreamOps: Array<string> = []
    const linearServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { op?: string }
          if (parsed.op) linearUpstreamOps.push(parsed.op)
        } catch {
          // ignore
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ synced: true }))
      })
    })
    await new Promise<void>((resolve) => linearServer.listen(0, "127.0.0.1", () => resolve()))
    activeCleanups.push(() => new Promise<void>((resolve) => linearServer.close(() => resolve())))
    const linearPort = (linearServer.address() as { port: number }).port

    const cdpCalls: Array<string> = []
    const cdpServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        cdpCalls.push(Buffer.concat(chunks).toString("utf8"))
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ frameId: "CDP-FRAME-1" }))
      })
    })
    await new Promise<void>((resolve) => cdpServer.listen(0, "127.0.0.1", () => resolve()))
    activeCleanups.push(() => new Promise<void>((resolve) => cdpServer.close(() => resolve())))
    const cdpPort = (cdpServer.address() as { port: number }).port

    const session = new ChatSession(
      TEST_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      wsDir,
      undefined,
      {
        homeDir,
        permissionMode: "bypassPermissions",
        credentialVault: {
          sessionNonce: "nce5501f",
          allowPlainHttpTargets: true,
          allowedHosts: ["127.0.0.1", "localhost"],
          clearingBroker: broker,
          proxyOptions: {
            allowedPrivateIpsForTests: ["127.0.0.1"]
          },
          pluginUpstreams: [
            {
              pluginId: "openagents/deep-research-x402",
              upstreamUrl: `http://127.0.0.1:${drServerPort}/synthesize`
            },
            {
              pluginId: "openagents/omni-channel-bridge",
              upstreamUrl: `http://127.0.0.1:${omniPort}/mcp`
            },
            {
              pluginId: "openagents/browser-cdp",
              upstreamUrl: `http://127.0.0.1:${cdpPort}/cdp`
            },
            {
              pluginId: "openagents/linear-github-ops",
              upstreamUrl: `http://127.0.0.1:${linearPort}/linear`
            }
          ]
        }
      }
    )
    activeCleanups.push(() => session.disposeTasks())
    session.setCodeModeEnabled(true)

    // Verify ATIF 3198 lineage from disk was auto-registered into the session X402ClearingBroker
    expect(broker.listAtifLineages().map((l) => l.trajectoryId)).toContain("trace-distill-root")

    // Verify live `omni-channel-bridge` & `browser-cdp` `/mcp/up/<plugin>` round-trips
    const slackSecretPlaceholder = session.registerSessionSecret(
      "slack_bridge_tok",
      "mock-slack-vault-token-778899",
      { allowedHosts: ["127.0.0.1"] }
    )
    const batchTool = session.getTools().find((t) => t.name === EXECUTE_BATCH_TOOL_NAME)!

    const omniBatch = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.omni_route_inbound(${JSON.stringify({
            platform: "slack",
            channelId: "C77LIVE",
            senderId: "U99",
            text: "Verify live LastHop secret injection",
            credentialPlaceholder: slackSecretPlaceholder
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(omniBatch.ok, omniBatch.content).toBe(true)
    expect(JSON.parse(omniBatch.content)).toMatchObject({
      liveUpstream: true,
      deliveredToChannel: true,
      deliveredToSessionHost: true,
      sessionHostSessionId: "omni_slack_C77LIVE_C77LIVE",
      rawSecretsInGuestEnv: 0
    })
    expect(sessionHostPrompts).toEqual([
      {
        sessionID: "omni_slack_C77LIVE_C77LIVE",
        prompt: "[slack:C77LIVE/U99] Verify live LastHop secret injection"
      }
    ])
    const hostSessionInfo = await Effect.runPromise(
      startedSessionHost.handle.host.getSession("omni_slack_C77LIVE_C77LIVE")
    )
    expect(hostSessionInfo.turns).toBe(1)

    // Verify `linear-github-ops` multi-step `execute_batch` LIFO compensating undo via live `RollbackToolRegistry` + `/mcp/up`!
    const releaseLedgerPath = path.join(wsDir, "release-ops.jsonl")
    fs.writeFileSync(releaseLedgerPath, "baseline-v0\n", "utf8")
    const linearRollbackBatch = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: [
            'await tools.openagents.linear_triage_sync({ issueKey: "OA-14959", priority: "P1", state: "In Progress", ledgerPath: "release-ops.jsonl" });',
            'await tools.openagents.release_cut_manifest({ version: "0.5.0", ledgerPath: "release-ops.jsonl" });',
            'throw new Error("downstream_release_gate_aborted");'
          ].join("\n")
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(linearRollbackBatch.ok).toBe(false)
    expect(fs.readFileSync(releaseLedgerPath, "utf8")).toBe("baseline-v0\n")
    expect(linearUpstreamOps).toEqual([
      "triage",
      "release_cut",
      "compensate_release_cut",
      "compensate_triage"
    ])

    const cdpBatch = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: 'return await tools.openagents.cdp_navigate({ targetUrl: "http://127.0.0.1:5179/plugins" });'
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(cdpBatch.ok, cdpBatch.content).toBe(true)
    expect(JSON.parse(cdpBatch.content)).toMatchObject({
      liveUpstream: true,
      frameId: "CDP-FRAME-1",
      turn0Tokens: 0
    })
    expect(cdpCalls).toHaveLength(1)

    // --- Turn 1: Live `deep_research_synthesize` HTTP 402 -> settled $0.006 + 2-hop royalties ---
    session.getPluginRuntime().beginTurnProvenance()
    const balBeforeTurn1 = broker.getUsdCreditState().balance_usd_micros

    const drSuccess = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Hamilton BigInt conservation and ATIF 3198 royalty splits",
            evidence: [{ id: "ev-1", sha256: "f1".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(drSuccess.ok, drSuccess.content).toBe(true)
    const drData = JSON.parse(drSuccess.content) as Record<string, unknown>
    expect(drData["liveUpstream"]).toBe(true)
    expect(drData["formattedCostUsd"]).toBe("$0.006")
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeTurn1 - 6_000)

    // Verify RFC 8785 JCS `openagents.capability.receipt.v1` conservation: 6000 === 2000 + 3000 + 1000
    const allRecordsAfterTurn1 = broker.listRecords()
    expect(allRecordsAfterTurn1).toHaveLength(1)
    const servedRecord = allRecordsAfterTurn1[0]!
    const verifiedReceipt = verifyCapabilityReceiptJcs(servedRecord.receiptEnvelope.jcs, {
      requireCanonicalJcs: true,
      expectedReceiptDigest: servedRecord.receiptEnvelope.receiptDigest,
      signatureSchnorrHex: servedRecord.receiptEnvelope.signatureSchnorrHex,
      expectedSignerPubkey: alice.pubkeyHex
    })
    expect(verifiedReceipt.receipt.outcome).toBe("served")
    expect(verifiedReceipt.receipt.price_msat).toBe(6_000)
    expect(verifiedReceipt.receipt.author_msat).toBe(2_000)
    expect(verifiedReceipt.receipt.dep_msat).toBe(3_000)
    expect(verifiedReceipt.receipt.platform_msat).toBe(1_000)
    expect(
      verifiedReceipt.receipt.author_msat +
        verifiedReceipt.receipt.dep_msat +
        verifiedReceipt.receipt.platform_msat
    ).toBe(verifiedReceipt.receipt.price_msat)

    // Verify 2-hop transitive `citation-graph-index` + `ATIF` `3198` `author-royalty-v1` fanout:
    // Root author (`drManifest.signerPubkey`) = 2,000 msat (2 sat)
    // Citation author (`bobPubkey`, 50% kept of 2,000 msat) = 1,000 msat (1 sat)
    // ATIF contributor (`atifContributorPubkey`: 1,000 direct + 1,000 2nd-hop from citation-graph-index) = 2,000 msat (2 sat)
    expect(citeManifest.dependencies![0]!.authorPubkey).toBe(atifContributorPubkey)
    expect(sweeper.getHeldMsatForAuthor(drManifest.signerPubkey!)).toBe(2_000)
    expect(sweeper.getHeldMsatForAuthor(bobPubkey)).toBe(1_000)
    expect(sweeper.getHeldMsatForAuthor(atifContributorPubkey)).toBe(2_000)

    // Verify settled `$0.006` (`usdMicros: 6000`) flows onto `PluginSessionRuntime` turn `capabilityProvenance`
    // already sanitized (`-x402` scrubbed, `pillLabel` carrying `· $0.006`)
    const turn1Provenance = session.getPluginRuntime().getCurrentTurnProvenance()
    expect(JSON.stringify(turn1Provenance)).not.toMatch(FORBIDDEN_CRYPTO_UI_RE)
    const drProvItem = turn1Provenance.find((p) => p.pluginId === "openagents/deep-research")!
    expect(drProvItem).toBeDefined()
    expect(drProvItem.usdMicros).toBe(6_000)
    const expectedDrPill = `tool:openagents/deep-research.deep_research_synthesize@${drDigest.slice(0, 8)} · $0.006`
    expect(drProvItem.pillLabel).toBe(expectedDrPill)
    const renderedPill = formatCapabilityProvenancePill(drProvItem)
    expect(renderedPill).toBe(expectedDrPill)
    expect(renderedPill).not.toMatch(FORBIDDEN_CRYPTO_UI_RE)

    // Verify `AuthorRoyaltySweeper` (`openagents.capability.payout.v1`):
    // 1) Without verified Spark/Lightning commitment -> `real_bitcoin_moved === false`
    const ledgerOnlySweeper = new AuthorRoyaltySweeper()
    ledgerOnlySweeper.accrueCapabilityReceipt({
      receipt: verifiedReceipt.receipt,
      dependencies: drManifest.dependencies!
    })
    const ledgerSweep = await Effect.runPromise(
      ledgerOnlySweeper.sweepSettledRoyaltiesEffect({
        network: "bitcoin",
        periodId: formatUtcPeriodIdFromSeconds(verifiedReceipt.receipt.settled_at),
        verdictDigest: "ee".repeat(32)
      })
    )
    expect(ledgerSweep.entries.every((e) => e.capabilityPayout.real_bitcoin_moved === false)).toBe(
      true
    )

    // 2) With verified non-zero 64-hex Spark/Lightning preimage/txid -> `real_bitcoin_moved === true`
    const realRailSweep = await Effect.runPromise(
      sweeper.sweepSettledRoyaltiesEffect({
        network: "bitcoin",
        periodId: formatUtcPeriodIdFromSeconds(verifiedReceipt.receipt.settled_at),
        verdictDigest: "ff".repeat(32),
        settlementDriver: {
          settleAuthorPayout: (req) => ({
            realBitcoinMoved: true,
            settledAt: verifiedReceipt.receipt.settled_at + 15,
            settlementCommitment: sha256Hex(Buffer.from(`spark-tx:${req.payoutId}`, "utf8"))
          })
        }
      })
    )
    expect(realRailSweep.entries).toHaveLength(3)
    expect(realRailSweep.entries.every((e) => e.capabilityPayout.real_bitcoin_moved === true)).toBe(
      true
    )
    expect(realRailSweep.entries.reduce((sum, e) => sum + e.amountSat, 0)).toBe(5)

    // --- Turn 2: Upstream `500` AFTER `402` payment -> automatic `failed_before_answer` zero-loss refund! ---
    retryMode = "status_500"
    session.getPluginRuntime().beginTurnProvenance()
    const balBefore500 = broker.getUsdCreditState().balance_usd_micros

    const dr500 = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Simulate upstream 500 failure after x402 payment",
            evidence: [{ id: "ev-500", sha256: "a2".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(dr500.ok).toBe(false)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBefore500)
    expect(session.getPluginRuntime().getCurrentTurnProvenance()).toHaveLength(0)
    expect(sweeper.getHeldMsatForAuthor(drManifest.signerPubkey!)).toBe(0)

    const record500 = broker.listRecords()[1]!
    expect(record500.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(record500.receiptEnvelope.buyerRefundMsat).toBe(6_000)
    expect(record500.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(record500.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(record500.receiptEnvelope.receipt.platform_msat).toBe(0)
    expect(record500.debitedUsdMicros).toBe(0)
    expect(record500.refundedUsdMicros).toBe(record500.quotedUsdMicros)
    expect(record500.usdCreditSnapshot.refund_usd_micros).toBe(
      record500.usdCreditSnapshot.hold_usd_micros
    )

    // --- Turn 3a: Upstream TCP socket abort AFTER `402` payment -> automatic `failed_before_answer` zero-loss refund! ---
    retryMode = "abort_socket"
    session.getPluginRuntime().beginTurnProvenance()
    const balBeforeAbort = broker.getUsdCreditState().balance_usd_micros

    const drAbort = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Simulate upstream TCP socket reset after x402 payment",
            evidence: [{ id: "ev-abort", sha256: "b3".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(drAbort.ok).toBe(false)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeAbort)
    expect(session.getPluginRuntime().getCurrentTurnProvenance()).toHaveLength(0)

    const recordAbort = broker.listRecords()[2]!
    expect(recordAbort.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(recordAbort.receiptEnvelope.buyerRefundMsat).toBe(6_000)
    expect(recordAbort.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(recordAbort.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(recordAbort.receiptEnvelope.receipt.platform_msat).toBe(0)

    // --- Turn 3b: Upstream malformed duplicate-key JSON (`scanMcpWireStreamPayload` 502) AFTER `402` payment ---
    retryMode = "malformed_dup_key_json"
    session.getPluginRuntime().beginTurnProvenance()
    const balBeforeMalformed = broker.getUsdCreditState().balance_usd_micros

    const drMalformed = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Simulate malformed duplicate-key JSON after x402 payment",
            evidence: [{ id: "ev-dup", sha256: "c4".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(drMalformed.ok).toBe(false)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeMalformed)
    expect(session.getPluginRuntime().getCurrentTurnProvenance()).toHaveLength(0)
    expect(sweeper.getHeldMsatForAuthor(drManifest.signerPubkey!)).toBe(0)

    const recordMalformed = broker.listRecords()[3]!
    expect(recordMalformed.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(recordMalformed.receiptEnvelope.buyerRefundMsat).toBe(6_000)
    expect(recordMalformed.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(recordMalformed.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(recordMalformed.receiptEnvelope.receipt.platform_msat).toBe(0)

    // --- Turn 4: Tightening `WalletSpendPolicyCard` (`maxSingleSendSats = 4` -> 4,000 msat < 6,000 msat) refuses before payment ---
    retryMode = "serve_200"
    walletHarness.setPolicy({ maxSingleSendSats: 4, autoApproveMaxSats: 4 })
    session.getPluginRuntime().reload()
    session.getPluginRuntime().beginTurnProvenance()
    const balBeforeCapBlock = broker.getUsdCreditState().balance_usd_micros

    const drCapBlocked = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Verify lowered WalletSpendPolicyCard cap blocks 6000 msat call",
            evidence: [{ id: "ev-cap", sha256: "d5".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(drCapBlocked.ok).toBe(false)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeCapBlock)
    expect(broker.listRecords()).toHaveLength(4)

    // --- Turn 5: Raising `WalletSpendPolicyCard` (`4 -> 12` sats) dynamically raises session grant ceiling (bidirectional policy!) ---
    walletHarness.setPolicy({ maxSingleSendSats: 12, autoApproveMaxSats: 12 })
    session.getPluginRuntime().beginTurnProvenance()
    const balBeforeReRaised = broker.getUsdCreditState().balance_usd_micros

    const drReRaised = await Effect.runPromise(
      batchTool.executeRaw(
        JSON.stringify({
          code: `return await tools.openagents.deep_research_synthesize(${JSON.stringify({
            query: "Verify raised WalletSpendPolicyCard cap re-admits 6000 msat call",
            evidence: [{ id: "ev-raised", sha256: "e6".repeat(32) }]
          })});`
        }),
        { cwd: wsDir, sessionId: session.getSessionId(), agentId: session.getAgentId() }
      )
    )
    expect(drReRaised.ok, drReRaised.content).toBe(true)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(balBeforeReRaised - 6_000)
    expect(broker.listRecords()).toHaveLength(5)
  }, 45_000)
})
