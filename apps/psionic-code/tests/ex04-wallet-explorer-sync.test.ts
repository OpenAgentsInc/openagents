import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as http from "node:http"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  deriveExplorerTxId,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  ExplorerTxAttestationV1Schema,
  mergeExplorerVerificationTiers,
  projectForPublicExplorer,
  type ExplorerTxAttestationV1,
  type ExplorerVerificationTier,
  type ProjectedExplorerResult
} from "@openagentsinc/shared/explorer.ts"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { NIP98_EVENT_KIND } from "@openagentsinc/shared/sovereign-identity.ts"
import {
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION
} from "@openagentsinc/shared/trace-broker.ts"
import {
  deriveNip06KeypairFromMnemonic,
  generateBip39Mnemonic12,
  readWalletPolicyFileSync,
  type BreezSdkInstance,
  type BreezSdkModule
} from "@openagentsinc/wallet"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import type { CustomDaveAdapter } from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import { runWalletCli, runWalletCliEffect } from "../src/modes/walletCli.ts"
import {
  EXPLORER_ATTESTATION_NOSTR_KIND,
  EXPLORER_ATTESTATION_NOSTR_TAG,
  readWalletExplorerOutboxSync,
  readWalletExplorerSyncedStateSync,
  resolveExplorerOutboxPath,
  resolveExplorerSyncedPath
} from "../src/wallet/walletExplorerSync.ts"
import {
  createPsionicWalletRuntime,
  makeWalletRuntimeLayer,
  registerWalletHostEffectRunner,
  setPsionicWalletRuntimeForTesting
} from "../src/wallet/walletRuntime.ts"
import { createWalletWorkspaceTools } from "../src/wallet/walletTools.ts"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

function encodeServerTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  }
  const hdr = Buffer.allocUnsafe(4)
  hdr[0] = 0x81
  hdr[1] = 126
  hdr.writeUInt16BE(payload.length, 2)
  return Buffer.concat([hdr, payload])
}

function consumeMaskedClientFrames(buf: Buffer): {
  readonly frames: ReadonlyArray<string>
  readonly remaining: Buffer
} {
  const frames: Array<string> = []
  let offset = 0
  while (offset + 2 <= buf.length) {
    const b1 = buf[offset + 1]!
    const masked = (b1 & 0x80) !== 0
    let len = b1 & 0x7f
    let pos = offset + 2
    if (len === 126) {
      if (pos + 2 > buf.length) break
      len = buf.readUInt16BE(pos)
      pos += 2
    } else if (len === 127) {
      if (pos + 8 > buf.length) break
      len = Number(buf.readBigUInt64BE(pos))
      pos += 8
    }
    const maskLen = masked ? 4 : 0
    if (pos + maskLen + len > buf.length) break
    const payload = Buffer.allocUnsafe(len)
    if (masked) {
      const mask = buf.subarray(pos, pos + 4)
      for (let i = 0; i < len; i += 1) {
        payload[i] = buf[pos + 4 + i]! ^ mask[i & 3]!
      }
    } else {
      buf.copy(payload, 0, pos, pos + len)
    }
    const opcode = buf[offset]! & 0x0f
    if (opcode === 0x1) {
      frames.push(payload.toString("utf8"))
    }
    offset = pos + maskLen + len
  }
  return { frames, remaining: buf.subarray(offset) }
}

interface LoopbackRelayHandle {
  readonly url: string
  readonly receivedEvents: Array<SignedNostrEvent>
  readonly close: () => Promise<void>
}

async function startLoopbackNostrRelay(): Promise<LoopbackRelayHandle> {
  const receivedEvents: Array<SignedNostrEvent> = []
  const openSockets = new Set<net.Socket>()
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/nostr+json" })
    res.end(
      JSON.stringify({
        name: "loopback-ex04-relay",
        limitation: { payment_required: false, restricted_writes: false, min_pow_difficulty: 0 }
      })
    )
  })
  server.on("upgrade", (req, socket) => {
    const netSock = socket as net.Socket
    openSockets.add(netSock)
    netSock.once("close", () => openSockets.delete(netSock))
    const key = String(req.headers["sec-websocket-key"] ?? "")
    const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64")
    netSock.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n"
      ].join("\r\n")
    )
    let recvBuf = Buffer.alloc(0)
    netSock.on("data", (chunk: Buffer) => {
      recvBuf = Buffer.concat([recvBuf, chunk])
      const parsed = consumeMaskedClientFrames(recvBuf)
      recvBuf = Buffer.from(parsed.remaining)
      for (const frame of parsed.frames) {
        try {
          const msg = JSON.parse(frame) as unknown
          if (Array.isArray(msg) && msg[0] === "EVENT" && msg[1]) {
            const check = verifyNostrEvent(msg[1])
            const ev = msg[1] as SignedNostrEvent
            if (check.ok) {
              receivedEvents.push(ev)
              netSock.write(encodeServerTextFrame(JSON.stringify(["OK", ev.id, true, ""])))
            } else {
              netSock.write(
                encodeServerTextFrame(JSON.stringify(["OK", ev.id ?? "", false, check.reason]))
              )
            }
          } else if (Array.isArray(msg) && msg[0] === "REQ" && typeof msg[1] === "string") {
            netSock.write(encodeServerTextFrame(JSON.stringify(["EOSE", msg[1]])))
          }
        } catch {
          // Ignore malformed WS text
        }
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  return {
    url: `ws://127.0.0.1:${port}`,
    receivedEvents,
    close: async () => {
      for (const s of openSockets) s.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

interface VerifiedIngestCall {
  readonly nip98Event: SignedNostrEvent
  readonly attestations: ReadonlyArray<ExplorerTxAttestationV1>
  readonly rawBody: string
}

interface StoredIngestLedgerEntry {
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly amountMsat: number
  readonly feeMsat: number
  readonly createdAtMs: number
  hasSenderSig: boolean
  hasRecipientSig: boolean
  payerActorKey: string
  payeeActorKey: string
  verificationTier: ExplorerVerificationTier
  lastProjected?: ProjectedExplorerResult | undefined
}

interface LoopbackIngestServerHandle {
  readonly url: string
  readonly calls: Array<VerifiedIngestCall>
  readonly ledgerByAnchor: Map<string, StoredIngestLedgerEntry>
  setNextStatusOverride: (status: number | null) => void
  readonly close: () => Promise<void>
}

async function startLoopbackExplorerIngestServer(): Promise<LoopbackIngestServerHandle> {
  const calls: Array<VerifiedIngestCall> = []
  const ledgerByAnchor = new Map<string, StoredIngestLedgerEntry>()
  let nextStatusOverride: number | null = null
  let port = 0

  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8")
      const expectedUrl = `http://127.0.0.1:${port}/api/v1/explorer/ingest`

      if (req.method !== "POST" || req.url !== "/api/v1/explorer/ingest") {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "not_found" }))
        return
      }

      if (nextStatusOverride !== null) {
        const code = nextStatusOverride
        nextStatusOverride = null
        res.writeHead(code, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: `simulated_${code}` }))
        return
      }

      // 1. Verify NIP-98 kind:27235 HTTP Authorization header
      const authHeader = req.headers["authorization"]
      if (!authHeader || !authHeader.startsWith("Nostr ")) {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "missing_nip98" }))
        return
      }
      let nip98Event: SignedNostrEvent
      try {
        const parsedEv = JSON.parse(
          Buffer.from(authHeader.slice("Nostr ".length).trim(), "base64").toString("utf8")
        ) as unknown
        const sigCheck = verifyNostrEvent(parsedEv)
        if (!sigCheck.ok) {
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: false, error: sigCheck.reason }))
          return
        }
        nip98Event = parsedEv as SignedNostrEvent
      } catch {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "invalid_nip98_json" }))
        return
      }

      const uTag = nip98Event.tags.find((t) => t[0] === "u")?.[1]
      const methodTag = nip98Event.tags.find((t) => t[0] === "method")?.[1]
      const payloadTag = nip98Event.tags.find((t) => t[0] === "payload")?.[1]
      if (
        nip98Event.kind !== NIP98_EVENT_KIND ||
        uTag !== expectedUrl ||
        methodTag !== "POST" ||
        payloadTag !== sha256Hex(rawBody)
      ) {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "nip98_claims_mismatch" }))
        return
      }

      // 2. Decode & project ExplorerTxAttestationV1 batch
      let attestations: Array<ExplorerTxAttestationV1>
      try {
        const parsedBody = JSON.parse(rawBody) as { readonly attestations?: unknown }
        if (!Array.isArray(parsedBody.attestations) || parsedBody.attestations.length === 0) {
          throw new Error("Expected non-empty attestations[]")
        }
        attestations = parsedBody.attestations.map((item) =>
          Schema.decodeUnknownSync(ExplorerTxAttestationV1Schema)(item)
        )
      } catch (err) {
        res.writeHead(422, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        )
        return
      }

      for (const att of attestations) {
        if (att.reporterPubkeyHex !== nip98Event.pubkey) {
          res.writeHead(403, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: false, error: "reporter_pubkey_mismatch" }))
          return
        }
        if (att.nostrSigEvent !== null && att.nostrSigEvent !== undefined) {
          const check3191 = verifyNostrEvent(att.nostrSigEvent)
          if (!check3191.ok) {
            res.writeHead(422, { "content-type": "application/json" })
            res.end(JSON.stringify({ ok: false, error: check3191.reason }))
            return
          }
        }

        let entry = ledgerByAnchor.get(att.settlementAnchorKey)
        if (!entry) {
          entry = {
            txId: deriveExplorerTxId(att.settlementAnchorKey, att.settledAtMs),
            settlementAnchorKey: att.settlementAnchorKey,
            amountMsat: att.amountMsat,
            feeMsat: att.feeMsat,
            createdAtMs: att.settledAtMs,
            hasSenderSig: false,
            hasRecipientSig: false,
            payerActorKey: att.payerActorKey,
            payeeActorKey: att.payeeActorKey,
            verificationTier: "tier_0_quarantined"
          }
          ledgerByAnchor.set(att.settlementAnchorKey, entry)
        }
        if (att.reporterRole === "sender") {
          entry.hasSenderSig = true
          entry.payerActorKey = att.payerActorKey
        }
        if (att.reporterRole === "recipient" && att.amountMsat === entry.amountMsat) {
          entry.hasRecipientSig = true
          entry.payeeActorKey = att.payeeActorKey
        }
        entry.verificationTier = mergeExplorerVerificationTiers({
          existingTier: entry.verificationTier,
          hasSenderSig: entry.hasSenderSig,
          hasRecipientSig: entry.hasRecipientSig
        })

        // Verify conservation & L0..L3 projection whenever no Sovereign L3 explicit test override applies
        const anySov =
          att.payerActorKey.includes(CANONICAL_SOVEREIGN_AGENTS[3]!.npub) ||
          att.payeeActorKey.includes(CANONICAL_SOVEREIGN_AGENTS[3]!.npub)
        if (!(anySov && att.disclosureLevel === "L3_aggregate_only")) {
          const grossInMsat = att.amountMsat + att.feeMsat
          entry.lastProjected = projectForPublicExplorer({
            settlementAnchorKey: att.settlementAnchorKey,
            parentTxId: att.parentTxId ?? null,
            txKind: att.txKind,
            status: "settled",
            rail: att.rail,
            primaryUnit: "sats",
            realBitcoinMoved: true,
            verificationTier: entry.verificationTier,
            disclosureLevel: att.disclosureLevel,
            createdAtMs: entry.createdAtMs,
            settledAtMs: att.settledAtMs,
            summary: att.memo ?? `${att.txKind} settlement`,
            conservation: {
              grossInMsat,
              settledPayeesMsat: att.amountMsat,
              feeMsat: att.feeMsat,
              buyerRefundMsat: 0,
              carriedForwardMsat: 0,
              grossInUsdMicros: 0,
              settledPayeesUsdMicros: 0,
              feeUsdMicros: 0,
              buyerRefundUsdMicros: 0,
              conserved: true
            },
            work: {
              workKind: att.workKind,
              primaryArtifactKey: att.artifactKey,
              artifactLabel: att.artifactLabel ?? null,
              ...(att.workMetrics ? { metrics: att.workMetrics } : {})
            },
            legs: [
              {
                direction: "debit",
                actorKey: entry.payerActorKey,
                counterpartyActorKey: entry.payeeActorKey,
                legDisclosureLevel: att.payerDisclosureLevel,
                role: "peer_sender",
                shareBps: 10_000,
                amountMsat: grossInMsat,
                amountSats: Math.floor(grossInMsat / 1000),
                amountUsdMicros: 0,
                status: "settled",
                workKind: att.workKind,
                artifactKey: att.artifactKey,
                memo: att.memo
              },
              {
                direction: "credit",
                actorKey: entry.payeeActorKey,
                counterpartyActorKey: entry.payerActorKey,
                legDisclosureLevel: att.payeeDisclosureLevel,
                role: "peer_recipient",
                shareBps: 10_000,
                amountMsat: att.amountMsat,
                amountSats: Math.floor(att.amountMsat / 1000),
                amountUsdMicros: 0,
                status: "settled",
                workKind: att.workKind,
                artifactKey: att.artifactKey,
                memo: att.memo
              },
              ...(att.feeMsat > 0
                ? [
                    {
                      direction: "fee" as const,
                      actorKey: "pool:spark_network",
                      counterpartyActorKey: entry.payerActorKey,
                      legDisclosureLevel: "L0_public_full" as const,
                      role: "network_fee" as const,
                      shareBps: 0,
                      amountMsat: att.feeMsat,
                      amountSats: Math.floor(att.feeMsat / 1000),
                      amountUsdMicros: 0,
                      status: "settled" as const,
                      workKind: att.workKind,
                      artifactKey: null,
                      memo: null
                    }
                  ]
                : [])
            ],
            proofs: att.proofs
          })
        }
      }

      calls.push({ nip98Event, attestations, rawBody })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          ingested: attestations.length
        })
      )
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  port = (server.address() as net.AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/api/v1/explorer/ingest`,
    calls,
    ledgerByAnchor,
    setNextStatusOverride: (s) => {
      nextStatusOverride = s
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

interface StubDepositInfo {
  readonly txid: string
  readonly vout: number
  readonly amountSats: number
  readonly isMature: boolean
}

type StubSdkPayment = Awaited<ReturnType<BreezSdkInstance["listPayments"]>>["payments"][number]
type StubSdkConfig = ReturnType<BreezSdkModule["defaultConfig"]>
type StubSdkInputType = Awaited<ReturnType<BreezSdkInstance["parse"]>>

interface InMemorySparkBus {
  createWalletModule: (opts: {
    readonly sparkAddress: string
    readonly initialBalanceSats: number
    readonly initialDeposits?: ReadonlyArray<StubDepositInfo> | undefined
  }) => {
    readonly module: BreezSdkModule
    readonly injectInboundPayment: (p: StubSdkPayment) => void
  }
}

function createInMemorySparkBus(): InMemorySparkBus {
  const inboxes = new Map<string, (p: StubSdkPayment) => void>()
  let seq = 0

  return {
    createWalletModule({ sparkAddress, initialBalanceSats, initialDeposits }) {
      let balanceSats = initialBalanceSats
      const payments: Array<StubSdkPayment> = []
      const deposits: Array<StubDepositInfo> = [...(initialDeposits ?? [])]

      const injectInboundPayment = (p: StubSdkPayment): void => {
        payments.unshift(p)
        balanceSats += Number(p.amount)
      }
      inboxes.set(sparkAddress.toLowerCase(), injectInboundPayment)

      const module: BreezSdkModule = {
        defaultConfig: (network) =>
          ({
            network,
            syncIntervalSecs: 60,
            preferSparkOverLightning: true,
            exitChainAutoFetchEnabled: false,
            useDefaultExternalInputParsers: false,
            privateEnabledDefault: false,
            leafOptimizationConfig: { autoEnabled: false, multiplicity: 1 },
            tokenOptimizationConfig: {
              autoEnabled: false,
              targetOutputCount: 1,
              minOutputsThreshold: 10
            },
            maxConcurrentClaims: 4,
            backgroundTasksEnabled: false
          }) as StubSdkConfig,
        connect: async () => ({
          getInfo: async () => ({
            identityPubkey: "02" + "a".repeat(64),
            balanceSats,
            tokenBalances: new Map(),
            recoverableFundsSats: 0
          }),
          syncWallet: async () => ({}),
          receivePayment: async () => ({
            paymentRequest: sparkAddress,
            fee: 0n
          }),
          parse: async (input): Promise<StubSdkInputType> => {
            if (input.startsWith("bc1") || input.startsWith("tb1")) {
              return {
                type: "bitcoinAddress",
                address: input,
                network: "bitcoin",
                source: {}
              }
            }
            return {
              type: "sparkAddress",
              address: input,
              identityPublicKey: "02" + "b".repeat(64),
              network: "bitcoin",
              source: {}
            }
          },
          prepareSendPayment: async (req) => {
            const addr = req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
            return {
              paymentMethod: { type: "sparkAddress", address: addr, fee: 0n },
              amount: req.amount ?? 25n,
              feePolicy: "feesExcluded"
            }
          },
          sendPayment: async (req) => {
            const pm = req.prepareResponse.paymentMethod
            const targetAddr = pm.type === "sparkAddress" ? pm.address : ""
            const amt = req.prepareResponse.amount
            const transferId = crypto.randomUUID()
            const ts = Math.floor(Date.now() / 1000) + ++seq
            balanceSats = Math.max(0, balanceSats - Number(amt))
            const outbound: StubSdkPayment = {
              id: transferId,
              paymentType: "send",
              status: "completed",
              amount: amt,
              fees: 0n,
              timestamp: ts,
              method: "spark",
              details: { type: "spark" }
            }
            payments.unshift(outbound)

            // Deliver matching transferId into recipient's Spark inbox!
            const recipientInbox = inboxes.get(targetAddr.toLowerCase())
            if (recipientInbox) {
              recipientInbox({
                id: transferId,
                paymentType: "receive",
                status: "completed",
                amount: amt,
                fees: 0n,
                timestamp: ts,
                method: "spark",
                details: { type: "spark" }
              })
            }
            return { payment: outbound }
          },
          prepareLnurlPay: async () => {
            throw new Error("unused")
          },
          lnurlPay: async () => {
            throw new Error("unused")
          },
          listPayments: async ({ offset = 0, limit = 25 }) => ({
            payments: payments.slice(offset, offset + limit)
          }),
          listUnclaimedDeposits: async () => ({ deposits: [...deposits] }),
          claimDeposit: async (req) => {
            const idx = deposits.findIndex((d) => d.txid === req.txid && d.vout === req.vout)
            const found =
              idx >= 0
                ? deposits.splice(idx, 1)[0]!
                : { txid: req.txid, vout: req.vout, amountSats: 1_000, isMature: true }
            const claimPay: StubSdkPayment = {
              id: crypto.randomUUID(),
              paymentType: "receive",
              status: "completed",
              amount: BigInt(found.amountSats),
              fees: 50n,
              timestamp: Math.floor(Date.now() / 1000),
              method: "deposit",
              details: { type: "deposit", txId: req.txid, vout: req.vout }
            }
            payments.unshift(claimPay)
            balanceSats += found.amountSats
            return {
              outcome: {
                type: "settled",
                payment: claimPay
              }
            }
          },
          disconnect: async () => {}
        })
      }

      return { module, injectInboundPayment }
    }
  }
}

function writeEligibleAtifSession(homeDir: string, sessionId: string): void {
  const sessDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
  fs.mkdirSync(sessDir, { recursive: true })
  const now = new Date().toISOString()
  const lines = [
    JSON.stringify({
      type: "session_start",
      version: 1,
      sessionId,
      cwd: "/tmp/repo",
      model: "google/gemini-3.8-flash",
      ts: now
    }),
    JSON.stringify({
      type: "user_prompt",
      turn: 1,
      prompt: "Implement fib(10) and run node check",
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 1,
      id: "call_1",
      name: "write_file",
      arguments: { path: "fib.js" },
      content: "Wrote fib.js",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 2,
      id: "call_2",
      name: "bash",
      arguments: { command: "node -e 'console.log(55)'" },
      content: "55",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 2,
      id: "call_3",
      name: "read_file",
      arguments: { path: "fib.js" },
      content: "export const fib = (n) => n <= 1 ? n : fib(n-1) + fib(n-2)",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "assistant_turn",
      turn: 1,
      text: "Implemented fib(10) === 55.",
      ts: now
    })
  ]
  fs.writeFileSync(path.join(sessDir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`, "utf8")
}

const tempDirs: Array<string> = []
const closeHandles: Array<() => Promise<void>> = []

function makeTempDir(prefix = "oa-ex04-sync-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  delete process.env["OA_EXPLORER_INGEST_URL"]
  delete process.env["OA_EXPLORER_RELAY_URLS"]

  while (closeHandles.length > 0) {
    const fn = closeHandles.pop()!
    await fn()
  }
  registerWalletHostEffectRunner(undefined)
  setPsionicWalletRuntimeForTesting(undefined)

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15021 (EX-04): Wallet & /earn Explorer Auto-Attestation, syncWallet Reconciliation & --privacy L0..L3", () => {
  it("attests wallet send to peer npub & dave across L0..L3 with valid NIP-98 headers, secret scrubbing, L1..L3 relay suppression, and retry deduplication", async () => {
    registerWalletHostEffectRunner((eff) => Effect.runPromise(eff))
    const relay = await startLoopbackNostrRelay()
    closeHandles.push(relay.close)
    const ingest = await startLoopbackExplorerIngestServer()
    closeHandles.push(ingest.close)

    const env: NodeJS.ProcessEnv = {
      OA_EXPLORER_INGEST_URL: ingest.url,
      OA_EXPLORER_RELAY_URLS: relay.url,
      OA_WALLET_NO_KEYCHAIN: "1"
    }

    const bus = createInMemorySparkBus()
    const dirA = makeTempDir("oa-ex04-walletA-")
    const dirB = makeTempDir("oa-ex04-walletB-")
    const modA = bus.createWalletModule({
      sparkAddress: "spark1pgsssenderwalletsparkaddress000000000000000",
      initialBalanceSats: 5_000
    })
    const modB = bus.createWalletModule({
      sparkAddress: "spark1pgsspeerrecipientwalletaddress0000000000000",
      initialBalanceSats: 0
    })

    const rtA = createPsionicWalletRuntime({
      config: { walletDir: dirA, allowKeychain: false, env, loadSdkModule: async () => modA.module },
      stateWatchPollMs: 0
    })
    const rtB = createPsionicWalletRuntime({
      config: { walletDir: dirB, allowKeychain: false, env, loadSdkModule: async () => modB.module },
      stateWatchPollMs: 0
    })
    closeHandles.push(() => rtA.disconnect(), () => rtB.disconnect())

    const createdA = await rtA.createWallet()
    const createdB = await rtB.createWallet()
    const npubA = createdA.snapshot.npub!
    const npubB = createdB.snapshot.npub!
    const pubkeyHexA = createdA.snapshot.pubkeyHex!
    const dave = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!

    const runCliA = async (argv: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await Effect.runPromise(
        runWalletCliEffect(argv, {
          stdout: (c) => {
            stdout += c
          },
          stderr: (c) => {
            stderr += c
          },
          isTty: false
        }).pipe(Effect.provide(makeWalletRuntimeLayer({ runtime: rtA })))
      )
      return { code, stdout, stderr }
    }

    // Planted secrets: OpenAI key, Nostr nsec, GitHub PAT, email, local path, AND valid 12-word BIP-39 mnemonic
    const plantedMnemonic = generateBip39Mnemonic12()
    const plantedOpenAiKey = "sk-proj-SecretOpenAiTokenValue1234567890abcdef"
    const plantedNsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5"
    const plantedGhp = "ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD"
    const dirtyMemo = `Audit payment ${plantedOpenAiKey} ${plantedNsec} ${plantedGhp} alice@openagents.com /Users/alice/keys.env ${plantedMnemonic}`

    // 1. L0 (`--privacy full`) to `dave`: broadcasts kind:3191 to relay AND POSTs NIP-98 to /api/v1/explorer/ingest with scrubbed memo
    const sendL0 = await runCliA([
      "send",
      "dave",
      "--amount",
      "25",
      "--privacy",
      "full",
      "--memo",
      dirtyMemo,
      "--yes",
      "--json"
    ])
    expect(sendL0.code).toBe(0)
    expect(ingest.calls).toHaveLength(1)
    expect(ingest.calls[0]!.nip98Event.pubkey).toBe(pubkeyHexA)
    const attL0 = ingest.calls[0]!.attestations[0]!
    expect(attL0.schema).toBe(EXPLORER_TX_ATTESTATION_SCHEMA_V1)
    expect(attL0.disclosureLevel).toBe("L0_public_full")
    expect(attL0.payerActorKey).toBe(`npub:${npubA}`)
    expect(attL0.payeeActorKey).toBe(dave.actorKey)
    expect(attL0.amountMsat).toBe(25_000)
    expect(attL0.nostrSigEvent).not.toBeNull()
    expect(relay.receivedEvents).toHaveLength(1)
    expect(relay.receivedEvents[0]!.kind).toBe(EXPLORER_ATTESTATION_NOSTR_KIND)
    expect(
      relay.receivedEvents[0]!.tags.some(
        (t) => t[0] === "t" && t[1] === EXPLORER_ATTESTATION_NOSTR_TAG
      )
    ).toBe(true)

    // Verify zero secret leakage across HTTP body, relay event, and 0o600 outbox file
    const outboxPathA = resolveExplorerOutboxPath(dirA)
    const syncedPathA = resolveExplorerSyncedPath(dirA)
    expect(fs.statSync(outboxPathA).mode & 0o777).toBe(0o600)
    expect(fs.statSync(syncedPathA).mode & 0o777).toBe(0o600)

    for (const surface of [
      ingest.calls[0]!.rawBody,
      relay.receivedEvents[0]!.content,
      fs.readFileSync(outboxPathA, "utf8")
    ]) {
      expect(surface).not.toContain(plantedOpenAiKey)
      expect(surface).not.toContain(plantedNsec)
      expect(surface).not.toContain(plantedGhp)
      expect(surface).not.toContain("alice@openagents.com")
      expect(surface).not.toContain("/Users/alice/keys.env")
      expect(surface).not.toContain(plantedMnemonic)
    }

    // 2. L1 (`--privacy pseudonymous`), L2 (`--privacy redacted`), and L3 (`--privacy aggregate`)
    //    to peer `npubB`: valid NIP-98 headers, ZERO additional relay broadcasts!
    for (const [flag, expectedLevel] of [
      ["pseudonymous", "L1_public_pseudonymous"],
      ["redacted", "L2_public_redacted"],
      ["aggregate", "L3_aggregate_only"]
    ] as const) {
      const res = await runCliA([
        "send",
        npubB,
        "--amount",
        "15",
        "--privacy",
        flag,
        "--memo",
        `Private ${flag} note ${plantedOpenAiKey}`,
        "--yes",
        "--json"
      ])
      expect(res.code).toBe(0)
      const latestCall = ingest.calls.at(-1)!
      expect(latestCall.attestations[0]!.disclosureLevel).toBe(expectedLevel)
      expect(latestCall.attestations[0]!.payeeActorKey).toBe(`npub:${npubB}`)
      expect(latestCall.attestations[0]!.nostrSigEvent).toBeNull()
      expect(latestCall.rawBody).not.toContain(plantedOpenAiKey)
    }
    // Relay count stayed strictly at 1 (only the L0 send was broadcast!)
    expect(relay.receivedEvents).toHaveLength(1)
    expect(ingest.calls).toHaveLength(4)

    // Also verify asymmetric Sovereign L2 (`dave` with `--privacy redacted` keeps Dave's leg at L0)
    const daveRedacted = await runCliA([
      "send",
      "dave",
      "--amount",
      "20",
      "--privacy",
      "redacted",
      "--yes",
      "--json"
    ])
    expect(daveRedacted.code).toBe(0)
    expect(relay.receivedEvents).toHaveLength(1)
    const daveRedactedAtt = ingest.calls.at(-1)!.attestations[0]!
    expect(daveRedactedAtt.disclosureLevel).toBe("L2_public_redacted")
    expect(daveRedactedAtt.payerDisclosureLevel).toBe("L2_public_redacted")
    expect(daveRedactedAtt.payeeDisclosureLevel).toBe("L0_public_full")

    // 3. Outbox persistence & deduplication across HTTP 503 failure -> retry -> subsequent sync
    ingest.setNextStatusOverride(503)
    const sendDuringOutage = await runCliA([
      "send",
      npubB,
      "--amount",
      "30",
      "--privacy",
      "redacted",
      "--yes",
      "--json"
    ])
    // Wallet send itself still succeeds even when Explorer ingest is temporarily 503!
    expect(sendDuringOutage.code).toBe(0)
    expect(ingest.calls).toHaveLength(5) // 503 was not recorded in successful `calls`
    expect(readWalletExplorerOutboxSync(dirA)).toHaveLength(6)

    // First `wallet status --sync` retries the pending un-ingested outbox line once -> 200 OK
    const syncRetry1 = await runCliA(["status", "--sync", "--json"])
    expect(syncRetry1.code).toBe(0)
    expect(ingest.calls).toHaveLength(6)
    expect(ingest.calls[5]!.attestations).toHaveLength(1)
    expect(ingest.calls[5]!.attestations[0]!.amountMsat).toBe(30_000)

    // Second `wallet status --sync` sends 0 duplicate HTTP requests!
    const syncRetry2 = await runCliA(["status", "--sync", "--json"])
    expect(syncRetry2.code).toBe(0)
    expect(ingest.calls).toHaveLength(6)
    expect(readWalletExplorerOutboxSync(dirA)).toHaveLength(6)
  })

  it("promotes unilateral npub_A -> npub_B send from tier_1 to tier_2 on npub_B wallet status --sync (1 deduplicated txId, 0 duplicates on re-sync)", async () => {
    registerWalletHostEffectRunner((eff) => Effect.runPromise(eff))
    const ingest = await startLoopbackExplorerIngestServer()
    closeHandles.push(ingest.close)

    const env: NodeJS.ProcessEnv = {
      OA_EXPLORER_INGEST_URL: ingest.url,
      OA_WALLET_NO_KEYCHAIN: "1"
    }

    const bus = createInMemorySparkBus()
    const dirA = makeTempDir("oa-ex04-bilateralA-")
    const dirB = makeTempDir("oa-ex04-bilateralB-")
    const modA = bus.createWalletModule({
      sparkAddress: "spark1pgssbilateralsender000000000000000000000000",
      initialBalanceSats: 1_000
    })
    const modB = bus.createWalletModule({
      sparkAddress: "spark1pgssbilateralrecipient000000000000000000000",
      initialBalanceSats: 0
    })

    const rtA = createPsionicWalletRuntime({
      config: { walletDir: dirA, allowKeychain: false, env, loadSdkModule: async () => modA.module },
      stateWatchPollMs: 0
    })
    const rtB = createPsionicWalletRuntime({
      config: { walletDir: dirB, allowKeychain: false, env, loadSdkModule: async () => modB.module },
      stateWatchPollMs: 0
    })
    closeHandles.push(() => rtA.disconnect(), () => rtB.disconnect())

    await rtA.createWallet()
    const createdB = await rtB.createWallet()
    const npubB = createdB.snapshot.npub!

    // Step 1: npub_A sends 50 sats to npub_B -> unilateral `tier_1_unilateral_signed_claim`
    const sendCode = await runWalletCli(
      ["send", npubB, "--amount", "50", "--privacy", "full", "--yes", "--json"],
      { getRuntime: () => rtA, stdout: () => {}, stderr: () => {}, isTty: false }
    )
    expect(sendCode).toBe(0)
    expect(ingest.ledgerByAnchor.size).toBe(1)

    const [anchorKey, entryAfterSend] = [...ingest.ledgerByAnchor.entries()][0]!
    expect(anchorKey.startsWith("spark:")).toBe(true)
    expect(entryAfterSend.verificationTier).toBe("tier_1_unilateral_signed_claim")
    expect(entryAfterSend.lastProjected?.publicTx.isPublicRowVisible).toBe(false)
    const canonicalTxId = entryAfterSend.txId

    // Step 2: npub_B runs `wallet status --sync` -> discovers inbound payment, emits `reporterRole: "recipient"`,
    //         promoting the EXACT SAME `txId` to `tier_2_bilateral_or_gateway_verified`!
    let statusOutB = ""
    const syncCode1 = await runWalletCli(["status", "--sync", "--json"], {
      getRuntime: () => rtB,
      stdout: (c) => {
        statusOutB += c
      },
      stderr: () => {},
      isTty: false
    })
    expect(syncCode1).toBe(0)
    expect(JSON.parse(statusOutB).balanceSats).toBe(50)

    expect(ingest.ledgerByAnchor.size).toBe(1) // Strictly 1 deduplicated tx!
    expect(ingest.calls).toHaveLength(2)
    expect(ingest.calls[1]!.attestations).toHaveLength(1)
    expect(ingest.calls[1]!.attestations[0]!.reporterRole).toBe("recipient")
    expect(ingest.calls[1]!.attestations[0]!.settlementAnchorKey).toBe(anchorKey)
    expect(ingest.calls[1]!.attestations[0]!.payeeActorKey).toBe(`npub:${npubB}`)

    const entryAfterSync = ingest.ledgerByAnchor.get(anchorKey)!
    expect(entryAfterSync.txId).toBe(canonicalTxId)
    expect(entryAfterSync.verificationTier).toBe("tier_2_bilateral_or_gateway_verified")
    expect(entryAfterSync.lastProjected?.publicTx.isPublicRowVisible).toBe(true)

    // Step 3: Re-running `wallet status --sync` on npub_B emits 0 duplicate attestations!
    const syncedStateB = readWalletExplorerSyncedStateSync(dirB)
    expect(syncedStateB.syncedPaymentIds.length).toBeGreaterThanOrEqual(2)
    const syncCode2 = await runWalletCli(["status", "--sync", "--json"], {
      getRuntime: () => rtB,
      stdout: () => {},
      stderr: () => {},
      isTty: false
    })
    expect(syncCode2).toBe(0)
    expect(ingest.calls).toHaveLength(2)
    expect(readWalletExplorerOutboxSync(dirB)).toHaveLength(1)
  })

  it("persists wallet policy --explorer-disclosure in policy.json, displays it in CLI, applies it as default send privacy, and attests claimDeposits + earn sell/refund", async () => {
    registerWalletHostEffectRunner((eff) => Effect.runPromise(eff))
    const relay = await startLoopbackNostrRelay()
    closeHandles.push(relay.close)
    const ingest = await startLoopbackExplorerIngestServer()
    closeHandles.push(ingest.close)

    const homeDir = makeTempDir("oa-ex04-home-")
    const walletDir = path.join(homeDir, ".openagents", "wallet")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const depositTxid = "e1".repeat(32)

    process.env["OA_EXPLORER_INGEST_URL"] = ingest.url
    process.env["OA_EXPLORER_RELAY_URLS"] = relay.url
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OA_EXPLORER_INGEST_URL: ingest.url,
      OA_EXPLORER_RELAY_URLS: relay.url,
      OA_WALLET_NO_KEYCHAIN: "1"
    }

    const bus = createInMemorySparkBus()
    const sellerMod = bus.createWalletModule({
      sparkAddress: "spark1pgsssellerhomewallet00000000000000000000000",
      initialBalanceSats: 200,
      initialDeposits: [{ txid: depositTxid, vout: 1, amountSats: 1_200, isMature: true }]
    })
    const peerMod = bus.createWalletModule({
      sparkAddress: "spark1pgsspeerhomewallet0000000000000000000000000",
      initialBalanceSats: 0
    })

    const sellerRt = createPsionicWalletRuntime({
      config: {
        homeDir,
        walletDir,
        allowKeychain: false,
        env,
        loadSdkModule: async () => sellerMod.module
      },
      stateWatchPollMs: 0
    })
    const peerRt = createPsionicWalletRuntime({
      config: {
        walletDir: makeTempDir("oa-ex04-peer-pol-"),
        allowKeychain: false,
        env,
        loadSdkModule: async () => peerMod.module
      },
      stateWatchPollMs: 0
    })
    setPsionicWalletRuntimeForTesting(sellerRt)
    closeHandles.push(() => sellerRt.disconnect(), () => peerRt.disconnect())

    await sellerRt.createWallet()
    const peerCreated = await peerRt.createWallet()
    const peerNpub = peerCreated.snapshot.npub!

    // 1. Update policy via `psionic-code wallet policy --explorer-disclosure redacted`
    let polHumanOut = ""
    const polCode = await runWalletCli(["policy", "--explorer-disclosure", "redacted"], {
      getRuntime: () => sellerRt,
      stdout: (c) => {
        polHumanOut += c
      },
      stderr: () => {},
      isTty: false
    })
    expect(polCode).toBe(0)
    expect(polHumanOut).toContain("Explorer disclosure:")
    expect(polHumanOut).toContain("redacted (L2_public_redacted)")

    const persistedPolicy = readWalletPolicyFileSync(path.join(walletDir, "policy.json"))
    expect(persistedPolicy.policy.explorerDisclosure).toBe("L2_public_redacted")

    // Reject invalid drop modes in CLI
    let badErr = ""
    const badCode = await runWalletCli(["policy", "--explorer-disclosure", "skip_logging"], {
      getRuntime: () => sellerRt,
      stdout: () => {},
      stderr: (c) => {
        badErr += c
      },
      isTty: false
    })
    expect(badCode).toBe(1)
    expect(badErr).toContain("100% of transactions")

    // 2. Agent `wallet_send` tool without explicit `privacy` inherits `L2_public_redacted` from policy
    sellerRt.updatePolicy({ autoApproveMaxSats: 500 })
    const tools = createWalletWorkspaceTools({ getRuntime: () => sellerRt })
    const sendTool = tools.find((t) => t.name === "wallet_send")!
    const toolRes = await Effect.runPromise(
      sendTool.executeRaw(
        JSON.stringify({ destination: peerNpub, amount_sats: 40 }),
        { cwd: homeDir } as never
      )
    )
    expect(toolRes.ok).toBe(true)
    expect(ingest.calls).toHaveLength(1)
    expect(ingest.calls[0]!.attestations[0]!.disclosureLevel).toBe("L2_public_redacted")
    expect(relay.receivedEvents).toHaveLength(0)

    // 3. `wallet deposits --claim` attests `bitcoin_l1_deposit_claim` (`btc:<txid>:<vout>`)
    const claimCode = await runWalletCli(["deposits", "--claim", "--json"], {
      getRuntime: () => sellerRt,
      stdout: () => {},
      stderr: () => {},
      isTty: false
    })
    expect(claimCode).toBe(0)
    expect(ingest.calls).toHaveLength(2)
    expect(ingest.calls[1]!.attestations[0]!.txKind).toBe("bitcoin_l1_deposit_claim")
    expect(ingest.calls[1]!.attestations[0]!.settlementAnchorKey).toBe(`btc:${depositTxid}:1`)
    expect(ingest.calls[1]!.attestations[0]!.reporterRole).toBe("recipient")

    // 4. Reset policy to `full` (`L0`) and run `psi earn sell --yes` + `psi earn refund --yes`
    sellerRt.updatePolicy({ explorerDisclosure: "L0_public_full" })
    writeEligibleAtifSession(homeDir, "sess-ex04-earn-1")
    const dave = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!
    const saleTransferId = crypto.randomUUID()
    const agreementEventId = "9d948c4952fca629c6b3960388d0f7656e29cb3f933a8542293f111b37cb7b1c"

    const customDaveAdapter: CustomDaveAdapter = {
      negotiate: async ({ bundles, visibility, attribution }) => ({
        daveNpub: dave.npub,
        davePubkeyHex: dave.pubkeyHex,
        daveVerifiedBalanceSats: 500,
        offerCardText: "Dave Offer: +25 sats",
        quote: {
          quoteId: "daveq_ex04_1",
          sellerAccountId: "nostr:seller",
          sellerPubkeyHex: deriveNip06KeypairFromMnemonic(await sellerRt.revealMnemonic()).pubkeyHex,
          visibility,
          attribution,
          termsVersion: TRACE_PURCHASE_TERMS_VERSION,
          termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
          usageGrant: {
            modelTraining: true,
            rewardAndRouterTraining: true,
            internalEvaluationAndDistillation: true,
            publicDisplayOnOpenAgents: true,
            publicDatasetRedistribution: true,
            publicLicense: "CC-BY-4.0"
          },
          prohibitions: [],
          perTraceOffers: bundles.map((b) => ({
            trajectoryId: b.valuation.trajectoryId,
            stepsDigest: b.valuation.stepsDigest,
            artifactSha256: b.valuation.artifactSha256,
            accepted: true,
            payoutSats: 25,
            provenance: "self_reported",
            scoreBreakdown: {
              outcomeScore: 0.9,
              recoveryScore: 0.2,
              complexityScore: 0.5,
              noveltyScore: 0.2,
              provenanceMultiplier: 1,
              visibilityMultiplier: 1.25
            }
          })),
          totalPayoutSats: 25,
          expiresAtMs: Date.now() + 300_000,
          brokerSignature: "d".repeat(64)
        }
      }),
      deliver: async ({ pending }) => ({
        agreementEventId,
        receipt: {
          purchaseId: "purch_ex04_1",
          quoteId: pending.quoteId,
          status: "settled",
          visibility: pending.visibility,
          acceptedTraceCount: pending.traceCount,
          settledSats: pending.totalPayoutSats,
          idempotencyUuid: "11111111-1111-5111-8111-111111111111",
          paymentHash: "f".repeat(64),
          paymentPreimage: "a".repeat(64),
          sparkTransferId: saleTransferId,
          buyerAgentNpub: pending.daveNpub,
          agreementEventId,
          publicTraceIds: [],
          settledAtMs: 1_797_818_582_000
        }
      })
    }

    const sellCode = await runEarnCli(
      ["sell", "--visibility", "public", "--attribution", "npub", "--yes", "--json"],
      {
        homeDir,
        traceSellerDir,
        sessionDirs: [path.join(homeDir, ".openagents", "psionic-code", "sessions")],
        customDaveAdapter,
        relayUrls: [relay.url],
        stdout: () => {},
        stderr: () => {}
      }
    )
    expect(sellCode).toBe(0)
    const saleAtt = ingest.calls.at(-1)!.attestations[0]!
    expect(saleAtt.txKind).toBe("earn_trace_sale")
    expect(saleAtt.reporterRole).toBe("recipient")
    expect(saleAtt.payerActorKey).toBe(dave.actorKey)
    expect(saleAtt.settlementAnchorKey).toBe(`spark:${saleTransferId}`)
    expect(saleAtt.artifactKey?.startsWith("atif:")).toBe(true)
    expect(saleAtt.proofs.some((p) => p.kind === "nostr_kind_31920" && p.ref === agreementEventId)).toBe(
      true
    )

    const saleLedgerEntry = ingest.ledgerByAnchor.get(`spark:${saleTransferId}`)!

    // Now run `psi earn refund --amount 10 --yes` -> emits `earn_trace_refund` linked to `saleLedgerEntry.txId`!
    const refundCode = await runEarnCli(["refund", "--amount", "10", "--yes", "--json"], {
      homeDir,
      traceSellerDir,
      walletRuntime: sellerRt,
      discoverDave: async () => ({
        davePubkeyHex: dave.pubkeyHex,
        daveNpub: dave.npub,
        name: "Dave",
        about: "Autonomous Bitcoin Trace Data Broker",
        taprootAddress: dave.taprootAddress,
        sparkAddress: dave.sparkAddress,
        verifiedBalanceSats: 475,
        nip65Relays: [relay.url],
        activeDemandTags: [],
        respondingRelays: [relay.url],
        profileEventId: "f".repeat(64),
        treasuryEventId: "e".repeat(64)
      }),
      stdout: () => {},
      stderr: () => {}
    })
    expect(refundCode).toBe(0)
    const refundAtt = ingest.calls.at(-1)!.attestations[0]!
    expect(refundAtt.txKind).toBe("earn_trace_refund")
    expect(refundAtt.reporterRole).toBe("sender")
    expect(refundAtt.payeeActorKey).toBe(dave.actorKey)
    expect(refundAtt.amountMsat).toBe(10_000)
    expect(refundAtt.parentTxId).toBe(saleLedgerEntry.txId)
  })
})
