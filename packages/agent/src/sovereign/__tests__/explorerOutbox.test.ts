import crypto from "node:crypto"
import fs from "node:fs"
import fsPromises from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  computeSettlementAnchorKey,
  ExplorerConservationError,
  projectForPublicExplorer,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import {
  generateNostrKeypair,
  signNostrEvent,
  verifyNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  buildAndSignTraceSaleAgreement,
  extractAtifValuationFeatures
} from "@openagentsinc/shared/trace-broker.ts"
import {
  closeLoopbackServer,
  listenLoopbackServer,
  makeDeferredPromise
} from "../asyncRuntime.ts"
import {
  BifrostNode,
  BIFROST_TRANSPORT_KIND,
  DAVE_WIRE_TAG,
  decodeGroupCredential,
  decodeShareCredential,
  deploySovereignAgent,
  encodeNpub,
  executeX402ComputeWithFrostSpend,
  EXPLORER_ATTESTATION_NOSTR_KIND,
  EXPLORER_ATTESTATION_WIRE_TAG,
  EXPLORER_OUTBOX_CURSOR_FILENAME,
  EXPLORER_OUTBOX_FILENAME,
  MultiRelayPool,
  NostrRelayClient,
  recordSovereignGenesisSeedAttestation,
  recordSovereignPeerBountyAttestation,
  resolveExplorerIngestUrl,
  SovereignCoreEngine,
  SovereignExplorerOutbox,
  spawnSovereignAgent,
  startDaveDaemonHost,
  startEmbeddedNostrRelay,
  X402ComputeBroker,
  type DaveDeliverResponseV1,
  type DaveNegotiateResponseV1,
  type EmbeddedNostrRelay,
  type SignedNostrEvent,
  type SovereignSettlementRail
} from "../index.ts"

interface RecordedIngestRequest {
  readonly method: string
  readonly url: string
  readonly authHeader: string | undefined
  readonly rawBody: string
  readonly attestations: ReadonlyArray<ExplorerTxAttestationV1>
  readonly statusReturned: number
}

async function startMockExplorerIngestServer(opts?: {
  readonly failFirstN?: number
  readonly onAcceptedBatch?: (batch: ReadonlyArray<ExplorerTxAttestationV1>) => void
}) {
  let remainingFailures = opts?.failFirstN ?? 0
  const requests: Array<RecordedIngestRequest> = []

  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Array<Buffer> = []
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      }
      const rawBody = Buffer.concat(chunks).toString("utf8")
      let attestations: ReadonlyArray<ExplorerTxAttestationV1> = []
      try {
        const parsed = JSON.parse(rawBody) as {
          readonly attestations?: ReadonlyArray<ExplorerTxAttestationV1>
        }
        attestations = parsed.attestations ?? []
      } catch {
        // leave empty on invalid json
      }

      if (remainingFailures > 0) {
        remainingFailures -= 1
        requests.push({
          method: req.method ?? "",
          url: req.url ?? "",
          authHeader: req.headers.authorization,
          rawBody,
          attestations,
          statusReturned: 503
        })
        res.writeHead(503, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ ok: false, error: "service_unavailable" }))
        return
      }

      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        authHeader: req.headers.authorization,
        rawBody,
        attestations,
        statusReturned: 200
      })
      opts?.onAcceptedBatch?.(attestations)
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ ok: true, accepted: attestations.length }))
    })()
  })

  await listenLoopbackServer(server, 0, "127.0.0.1")
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  const origin = `http://127.0.0.1:${port}`
  const ingestUrl = `${origin}/api/v1/explorer/ingest`

  return {
    origin,
    ingestUrl,
    requests,
    setRemainingFailures: (n: number) => {
      remainingFailures = n
    },
    close: async () => {
      await closeLoopbackServer(server)
    }
  }
}

function createTestSparkNetwork() {
  const balances = new Map<string, number>()
  const incomingByAddress = new Map<
    string,
    Array<{ readonly paymentId: string; readonly amountSats: number; readonly timestampSec: number }>
  >()

  const makeWallet = (label: string, initialSats = 0): SovereignSettlementRail => {
    const cleanTag = label.toLowerCase().replace(/[^acdefghjklmnpqrstuvwxyz023456789]/g, "")
    const randSuffix = crypto
      .randomBytes(16)
      .toString("hex")
      .replace(/1/g, "2")
      .replace(/b/g, "c")
    const sparkAddr = `spark1p${cleanTag}${randSuffix}`
    const btcAddr = `bc1p${cleanTag}${randSuffix}`
    balances.set(sparkAddr, initialSats)
    incomingByAddress.set(sparkAddr, [])

    return {
      railKind: "spark_mainnet",
      getSparkAddress: async () => sparkAddr,
      getBitcoinDepositAddress: async () => btcAddr,
      createBolt11Invoice: async (amountSats) => ({
        bolt11: `lnbc${amountSats}n1ptest${sparkAddr}`,
        feeSats: 0
      }),
      syncAndGetBalanceSats: async () => balances.get(sparkAddr) ?? 0,
      waitForBalanceAtLeast: async (minSats) => {
        const b = balances.get(sparkAddr) ?? 0
        if (b < minSats) throw new Error(`Balance ${b} < ${minSats}`)
        return b
      },
      sendPayment: async (req) => {
        const amt = req.amountSats ?? 0
        const cur = balances.get(sparkAddr) ?? 0
        if (amt <= 0 || cur < amt) {
          throw new Error(`Insufficient Spark balance ${cur} for ${amt}`)
        }
        balances.set(sparkAddr, cur - amt)
        const destBal = balances.get(req.destination) ?? 0
        balances.set(req.destination, destBal + amt)
        const paymentId = crypto.randomUUID()
        const bucket = incomingByAddress.get(req.destination) ?? []
        bucket.push({
          paymentId,
          amountSats: amt,
          timestampSec: Math.floor(Date.now() / 1000)
        })
        incomingByAddress.set(req.destination, bucket)
        return {
          paymentId,
          amountSats: amt,
          feeSats: 0,
          method: "spark"
        }
      },
      waitForIncomingPayment: async (req) => {
        const bucket = incomingByAddress.get(sparkAddr) ?? []
        const found = bucket.find(
          (p) => p.amountSats >= req.minAmountSats && !req.claimedPaymentIds.has(p.paymentId)
        )
        if (!found) {
          throw new Error(`No incoming Spark payment >= ${req.minAmountSats} sats on ${sparkAddr}`)
        }
        req.claimedPaymentIds.add(found.paymentId)
        return found
      },
      disconnect: async () => {}
    }
  }

  return { makeWallet }
}

function buildDistinctCleanAtifJsonl(sessionName: string, targetFile: string): string {
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-22T18:00:00Z"
      }
    },
    {
      type: "session",
      session_id: sessionName,
      session: {
        start_time: "2026-12-22T17:55:00Z",
        end_time: "2026-12-22T18:00:00Z",
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 }
      }
    },
    {
      type: "trajectory",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      trajectory: {
        ancestor_trajectory_ids: [],
        trajectory_depth: 0,
        status: "completed",
        start_time: "2026-12-22T17:55:00Z",
        end_time: "2026-12-22T18:00:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.6.0",
          model: { name: "google/gemini-4-carbon", provider: "openagents" }
        },
        environments: [
          {
            name: "host",
            os: "darwin",
            cwd: "$WORKSPACE",
            vcs: { type: "git", branch: "main" }
          }
        ],
        final_metrics: { total_steps: 4, total_input_tokens: 900, total_output_tokens: 300 },
        extensions: { "com.openagents.trace": { source_harness: "openagents" } }
      }
    },
    {
      type: "step",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      step: {
        step_id: 1,
        source: "user",
        start_time: "2026-12-22T17:55:00Z",
        end_time: "2026-12-22T17:55:01Z",
        content: [
          {
            type: "text",
            text: `Fix Context.Service handler for ${targetFile} in $WORKSPACE`
          }
        ]
      }
    },
    {
      type: "step",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      step: {
        step_id: 2,
        source: "agent",
        start_time: "2026-12-22T17:56:00Z",
        end_time: "2026-12-22T17:56:05Z",
        content: [
          { type: "text", text: `Running vitest suite on ${targetFile}` },
          { type: "action", action_id: "c1" }
        ],
        actions: [
          {
            action_id: "c1",
            type: "tool",
            name: "bash",
            arguments: { command: `pnpm test ${targetFile}` },
            errored: true,
            output: [{ type: "text", text: `FAIL ${targetFile} - exit code 1` }],
            canonical: {
              type: "shell_command",
              shell_command: { command: `pnpm test ${targetFile}`, exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: `req_oa_${sessionName}` }
      }
    },
    {
      type: "step",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-22T17:57:00Z",
        end_time: "2026-12-22T17:57:04Z",
        content: [
          { type: "text", text: `Applying deterministic fix in ${targetFile}` },
          { type: "action", action_id: "c2" }
        ],
        actions: [
          {
            action_id: "c2",
            type: "tool",
            name: "edit_file",
            arguments: { path: `$WORKSPACE/${targetFile}` },
            output: [{ type: "text", text: "Applied edit" }],
            canonical: {
              type: "file_write",
              file_write: { path: `$WORKSPACE/${targetFile}`, operation: "edit" }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    },
    {
      type: "step",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      step: {
        step_id: 4,
        source: "agent",
        start_time: "2026-12-22T17:58:00Z",
        end_time: "2026-12-22T17:58:06Z",
        content: [
          { type: "text", text: `Re-running vitest suite on ${targetFile}` },
          { type: "action", action_id: "c3" }
        ],
        actions: [
          {
            action_id: "c3",
            type: "tool",
            name: "bash",
            arguments: { command: `pnpm test ${targetFile}` },
            output: [{ type: "text", text: `PASS ${targetFile}` }],
            canonical: {
              type: "shell_command",
              shell_command: { command: `pnpm test ${targetFile}`, exit_code: 0 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    }
  ]
  return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`
}

describe("EX-03 Channel 2: SovereignExplorerOutbox & Sovereign Agent Producers (#15020)", () => {
  const core = SovereignCoreEngine.loadSync()
  let relayA: EmbeddedNostrRelay
  let relayB: EmbeddedNostrRelay

  beforeAll(async () => {
    relayA = await startEmbeddedNostrRelay({ core })
    relayB = await startEmbeddedNostrRelay({ core })
  })

  afterAll(async () => {
    await Promise.all([relayA.close(), relayB.close()])
  })

  it("keeps offline unit tests network-free unless enableRemoteFlush or ingestUrl is configured and blocks Sovereign L0 downgrades", async () => {
    expect(resolveExplorerIngestUrl()).toBeNull()
    expect(resolveExplorerIngestUrl({ enableRemoteFlush: false, ingestUrl: "https://openagents.com" })).toBeNull()
    expect(resolveExplorerIngestUrl({ explorerOrigin: "http://127.0.0.1:8787/" })).toBe(
      "http://127.0.0.1:8787/api/v1/explorer/ingest"
    )

    const memOutbox = new SovereignExplorerOutbox({
      signingSecretHex: core.deriveKeypairFromSecret().secretHex,
      core
    })
    expect(memOutbox.ingestUrl).toBeNull()

    const daveCanonical = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!
    await expect(
      memOutbox.record({
        settlementAnchorKey: "spark:00000000-0000-4000-8000-000000000001",
        txKind: "earn_trace_sale",
        rail: "spark_l2",
        payerDisclosureLevel: "L1_public_pseudonymous",
        payeeDisclosureLevel: "L0_public_full",
        reporterRole: "broker_daemon",
        payerActorKey: daveCanonical.actorKey,
        payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
        amountMsat: 25_000,
        feeMsat: 0,
        settledAtMs: Date.now(),
        workKind: "atif_trace",
        artifactKey: "atif:abc",
        memo: "Attempted sovereign downgrade",
        proofs: [
          {
            kind: "spark_transfer",
            ref: "00000000-0000-4000-8000-000000000001",
            verifiedAtMs: Date.now()
          }
        ]
      })
    ).rejects.toBeInstanceOf(ExplorerConservationError)

    await memOutbox.stop()
  })

  it("persists 0o600 fsync outbox + cursor across simulated restarts, recovers HTTP 503 -> 200 with valid NIP-98 kind:27235 auth, and chunks batches <= 50", async () => {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "oa-ex03-outbox-"))
    const deliveredSignal = makeDeferredPromise<void>()
    let acceptedTotal = 0

    const mockServer = await startMockExplorerIngestServer({
      failFirstN: 2,
      onAcceptedBatch: (batch) => {
        acceptedTotal += batch.length
        if (acceptedTotal >= 2) {
          deliveredSignal.resolve()
        }
      }
    })

    const signerKp = core.deriveKeypairFromSecret()

    try {
      // Process #1: ingest endpoint is down (HTTP 503); records spool durably to explorer-outbox.jsonl
      const outbox1 = new SovereignExplorerOutbox({
        stateDir: tmpDir,
        ingestUrl: mockServer.ingestUrl,
        signingSecretHex: signerKp.secretHex,
        autoFlush: false,
        core
      })

      const anchor1 = computeSettlementAnchorKey({
        kind: "spark",
        transferId: "11111111-2222-4333-8444-555555555551"
      })
      const anchor2 = computeSettlementAnchorKey({
        kind: "spark",
        transferId: "11111111-2222-4333-8444-555555555552"
      })

      const r1 = await outbox1.record({
        settlementAnchorKey: anchor1,
        txKind: "p2p_spark_transfer",
        rail: "spark_l2",
        disclosureLevel: "L0_public_full",
        reporterRole: "sender",
        payerActorKey: `npub:${encodeNpub(signerKp.pubkeyHex)}`,
        payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
        amountMsat: 25_000,
        feeMsat: 0,
        settledAtMs: 1_797_818_582_000,
        workKind: "spark_transfer",
        artifactKey: null,
        memo: "Peer transfer #1",
        proofs: [
          {
            kind: "spark_transfer",
            ref: "11111111-2222-4333-8444-555555555551",
            signerPubkeyHex: signerKp.pubkeyHex,
            verifiedAtMs: 1_797_818_582_000
          }
        ]
      })
      expect(r1.deduplicated).toBe(false)

      const dup1 = await outbox1.record({
        settlementAnchorKey: anchor1,
        txKind: "p2p_spark_transfer",
        rail: "spark_l2",
        disclosureLevel: "L0_public_full",
        reporterRole: "sender",
        payerActorKey: `npub:${encodeNpub(signerKp.pubkeyHex)}`,
        payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
        amountMsat: 25_000,
        feeMsat: 0,
        settledAtMs: 1_797_818_582_000,
        workKind: "spark_transfer",
        artifactKey: null,
        memo: "Duplicate peer transfer #1",
        proofs: []
      })
      expect(dup1.deduplicated).toBe(true)

      await outbox1.record({
        settlementAnchorKey: anchor2,
        txKind: "p2p_spark_transfer",
        rail: "spark_l2",
        disclosureLevel: "L0_public_full",
        reporterRole: "sender",
        payerActorKey: `npub:${encodeNpub(signerKp.pubkeyHex)}`,
        payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
        amountMsat: 40_000,
        feeMsat: 0,
        settledAtMs: 1_797_818_583_000,
        workKind: "spark_transfer",
        artifactKey: null,
        memo: "Peer transfer #2",
        proofs: [
          {
            kind: "spark_transfer",
            ref: "11111111-2222-4333-8444-555555555552",
            signerPubkeyHex: signerKp.pubkeyHex,
            verifiedAtMs: 1_797_818_583_000
          }
        ]
      })

      const outboxFile = path.join(tmpDir, EXPLORER_OUTBOX_FILENAME)
      const cursorFile = path.join(tmpDir, EXPLORER_OUTBOX_CURSOR_FILENAME)
      const outboxStat = await fsPromises.stat(outboxFile)
      expect(outboxStat.mode & 0o777).toBe(0o600)
      const lines = (await fsPromises.readFile(outboxFile, "utf8")).trim().split("\n")
      expect(lines.length).toBe(2)

      // Attempt flush #1 -> HTTP 503 failure, cursor must NOT be written/advanced
      const failedFlush = await outbox1.flushNow()
      expect(failedFlush.lastStatus).toBe(503)
      expect(failedFlush.flushed).toBe(0)
      expect(failedFlush.pending).toBe(2)
      expect(fs.existsSync(cursorFile)).toBe(false)
      expect(outbox1.getStats().outboxPendingCount).toBe(2)
      expect(outbox1.getStats().outboxFlushedCount).toBe(0)

      await outbox1.stop()

      // Process #2: simulates crash restart; autoFlush hits second 503 then recovers on HTTP 200!
      const outbox2 = new SovereignExplorerOutbox({
        stateDir: tmpDir,
        ingestUrl: mockServer.ingestUrl,
        signingSecretHex: signerKp.secretHex,
        autoFlush: true,
        baseBackoffMs: 30,
        maxBackoffMs: 120,
        core
      })
      expect(outbox2.getStats().outboxPendingCount).toBe(2)

      await Promise.race([
        deliveredSignal.promise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out awaiting 503 -> 200 backoff recovery")), 5_000)
        )
      ])
      await outbox2.stop()

      expect(outbox2.getStats().outboxPendingCount).toBe(0)
      expect(outbox2.getStats().outboxFlushedCount).toBe(2)
      expect(mockServer.requests.map((r) => r.statusReturned)).toEqual([503, 503, 200])

      // Verify NIP-98 kind:27235 Authorization header on every request + anti-replay nonce uniqueness
      const seenNip98Ids = new Set<string>()
      for (const req of mockServer.requests) {
        expect(req.method).toBe("POST")
        expect(req.url).toBe("/api/v1/explorer/ingest")
        expect(req.authHeader).toMatch(/^Nostr /)
        const decodedJson = Buffer.from(req.authHeader!.slice(6), "base64").toString("utf8")
        const nip98Ev = JSON.parse(decodedJson) as SignedNostrEvent
        expect(nip98Ev.kind).toBe(27235)
        expect(nip98Ev.pubkey).toBe(signerKp.pubkeyHex)
        expect(core.verifyNostrEvent(nip98Ev)).toBe(true)
        expect(verifyNostrEvent(nip98Ev).ok).toBe(true)
        expect(nip98Ev.tags.find((t) => t[0] === "u")?.[1]).toBe(mockServer.ingestUrl)
        expect(nip98Ev.tags.find((t) => t[0] === "method")?.[1]).toBe("POST")
        expect(nip98Ev.tags.find((t) => t[0] === "payload")?.[1]).toBe(sha256Hex(req.rawBody))
        expect(seenNip98Ids.has(nip98Ev.id)).toBe(false)
        seenNip98Ids.add(nip98Ev.id)
      }

      const cursorStat = await fsPromises.stat(cursorFile)
      expect(cursorStat.mode & 0o777).toBe(0o600)
      const cursorJson = JSON.parse(await fsPromises.readFile(cursorFile, "utf8")) as {
        readonly schema: string
        readonly flushedCount: number
        readonly flushedAnchorKeys: ReadonlyArray<string>
      }
      expect(cursorJson.schema).toBe("openagents.explorer.outbox-cursor.v1")
      expect(cursorJson.flushedCount).toBe(2)
      expect(cursorJson.flushedAnchorKeys).toEqual([anchor1, anchor2])

      // Process #3: re-opening stateDir deduplicates against explorer-outbox.cursor.json + batches <= 50
      const outbox3 = new SovereignExplorerOutbox({
        stateDir: tmpDir,
        ingestUrl: mockServer.ingestUrl,
        signingSecretHex: signerKp.secretHex,
        autoFlush: false,
        core
      })
      expect(outbox3.getStats().outboxPendingCount).toBe(0)
      expect(outbox3.getStats().outboxFlushedCount).toBe(2)

      const replayAfterRestart = await outbox3.record({
        settlementAnchorKey: anchor1,
        txKind: "p2p_spark_transfer",
        rail: "spark_l2",
        disclosureLevel: "L0_public_full",
        reporterRole: "sender",
        payerActorKey: `npub:${encodeNpub(signerKp.pubkeyHex)}`,
        payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
        amountMsat: 25_000,
        feeMsat: 0,
        settledAtMs: 1_797_818_582_000,
        workKind: "spark_transfer",
        artifactKey: null,
        memo: "Replay after restart",
        proofs: []
      })
      expect(replayAfterRestart.deduplicated).toBe(true)
      expect(mockServer.requests.length).toBe(3)

      // Enqueue 65 fresh attestations -> flushes in 2 batches of 50 + 15
      for (let i = 0; i < 65; i++) {
        const hexTail = i.toString(16).padStart(12, "0")
        await outbox3.record({
          settlementAnchorKey: `spark:99999999-0000-4000-8000-${hexTail}`,
          txKind: "p2p_spark_transfer",
          rail: "spark_l2",
          disclosureLevel: "L0_public_full",
          reporterRole: "sender",
          payerActorKey: `npub:${encodeNpub(signerKp.pubkeyHex)}`,
          payeeActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
          amountMsat: 1_000 * (i + 1),
          feeMsat: 0,
          settledAtMs: 1_797_818_600_000 + i,
          workKind: "spark_transfer",
          artifactKey: null,
          memo: `Batch item ${i}`,
          proofs: [
            {
              kind: "spark_transfer",
              ref: `99999999-0000-4000-8000-${hexTail}`,
              verifiedAtMs: 1_797_818_600_000 + i
            }
          ]
        })
      }
      const batchFlush = await outbox3.flushNow()
      expect(batchFlush.flushed).toBe(65)
      expect(batchFlush.pending).toBe(0)
      expect(outbox3.getStats().outboxFlushedCount).toBe(67)
      expect(mockServer.requests.slice(3).map((r) => r.attestations.length)).toEqual([50, 15])

      await outbox3.stop()
    } finally {
      await mockServer.close()
      await fsPromises.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces asymmetric Dave (L0) <-> seller (L0/L1/L2) trace-sale attestations, suppresses public kind:3191 on anonymous/none, and exposes /healthz outbox counters", async () => {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "oa-ex03-dave-"))
    // Hold ingest in HTTP 503 while 3 trace sales execute so /healthz outboxPendingCount is verified live
    const mockServer = await startMockExplorerIngestServer({ failFirstN: 99 })
    const railHub = createTestSparkNetwork()
    const daveRail = railHub.makeWallet("dave-ex03", 1_000)
    const sellerRail = railHub.makeWallet("seller-ex03", 0)

    const deployed = await deploySovereignAgent({
      relayUrl: [relayA.url, relayB.url],
      name: "DaveEx03",
      about: "Autonomous ATIF-v2.0 Trace Broker",
      goals: ["Purchase verified ATIF-v2.0 traces over Spark L2"],
      network: "mainnet",
      initialBalanceSats: 1_000,
      settlementRail: daveRail,
      policy: {
        allowanceSats: 900,
        perOperationCapSats: 200,
        feeCeilingSats: 10,
        reserveFloorSats: 50,
        warnAtBps: 7_500,
        conserveAtBps: 9_000,
        startsAtSec: Math.floor(Date.now() / 1000) - 60,
        expiresAtSec: Math.floor(Date.now() / 1000) + 86_400
      },
      core
    })
    // Stop deploy's standalone signer since startDaveDaemonHost starts its co-located signer
    deployed.policySigner.stop()
    deployed.policyRelay.close()

    const outbox = new SovereignExplorerOutbox({
      stateDir: tmpDir,
      ingestUrl: mockServer.ingestUrl,
      signingSecretHex: decodeShareCredential(deployed.bundle.runnerShareCredential)
        .transportSecretHex,
      autoFlush: false,
      core
    })

    const host = await startDaveDaemonHost({
      groupCredential: deployed.bundle.groupCredential,
      runnerShareCredential: deployed.bundle.runnerShareCredential,
      policyShareCredential: deployed.bundle.policyShareCredential,
      taprootPubkeyHex: deployed.bundle.taprootPubkeyHex,
      taprootAddress: deployed.bundle.taprootAddress,
      relayUrls: [relayA.url, relayB.url],
      settlementRail: daveRail,
      initialBalanceSats: 1_000,
      explorerOutbox: outbox,
      ledgerOptions: {
        maxPerTraceSats: 80,
        minPayableSats: 10,
        payoutScaleFactor: 0.25
      },
      healthHost: "127.0.0.1",
      healthPort: 0,
      core
    })

    const sellerKey = generateNostrKeypair()
    const sellerClient = await NostrRelayClient.connect(relayA.url, core)
    const sellerSparkAddr = await sellerRail.getSparkAddress()
    const sellerConvKey = core.singleConversationKey(
      sellerKey.privateKeyHex,
      deployed.bundle.agentPubkeyHex
    )

    const sellOneTrace = async (opts: {
      readonly sessionId: string
      readonly targetFile: string
      readonly visibility: "public" | "private"
      readonly attribution: "npub" | "anonymous" | "none"
    }): Promise<DaveDeliverResponseV1> => {
      const rawAtif = buildDistinctCleanAtifJsonl(opts.sessionId, opts.targetFile)
      const extracted = extractAtifValuationFeatures(rawAtif)

      const waitReply = <T>(expectedType: string): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Timed out waiting for ${expectedType}`)),
            10_000
          )
          const sub = sellerClient.subscribe(
            [
              {
                kinds: [BIFROST_TRANSPORT_KIND],
                "#p": [sellerKey.pubkeyHex],
                "#t": [DAVE_WIRE_TAG]
              }
            ],
            (ev) => {
              if (ev.pubkey !== deployed.bundle.agentPubkeyHex) return
              try {
                const plain = core.nip44DecryptWithConvKey(sellerConvKey, ev.content)
                const parsed = JSON.parse(plain) as {
                  sessionId?: string
                  type?: string
                  code?: string
                  message?: string
                }
                if (parsed.sessionId !== opts.sessionId) return
                if (parsed.type === "dave.error.v1") {
                  clearTimeout(timer)
                  sub.close()
                  reject(new Error(`Dave error (${parsed.code}): ${parsed.message}`))
                  return
                }
                if (parsed.type === expectedType) {
                  clearTimeout(timer)
                  sub.close()
                  resolve(parsed as T)
                }
              } catch {
                // ignore unrelated events
              }
            }
          )
        })

      const negPromise = waitReply<DaveNegotiateResponseV1>("dave.negotiate.res.v1")
      const negEv = signNostrEvent(
        {
          pubkey: sellerKey.pubkeyHex,
          created_at: Math.floor(Date.now() / 1000),
          kind: BIFROST_TRANSPORT_KIND,
          tags: [
            ["p", deployed.bundle.agentPubkeyHex],
            ["t", DAVE_WIRE_TAG]
          ],
          content: core.nip44EncryptWithConvKey(
            sellerConvKey,
            JSON.stringify({
              schema: "openagents.dave-trace-market.v1",
              type: "dave.negotiate.req.v1",
              sessionId: opts.sessionId,
              sellerMessage: `Selling trace for ${opts.targetFile}`,
              visibility: opts.visibility,
              attribution: opts.attribution,
              sellerSparkAddress: sellerSparkAddr,
              traces: [
                {
                  trajectoryId: extracted.trajectoryId,
                  stepsDigest: extracted.stepsDigest,
                  artifactSha256: extracted.artifactSha256,
                  byteLength: extracted.byteLength,
                  sourceHarness: "openagents",
                  modelNames: extracted.modelNames,
                  toolNames: extracted.toolNames,
                  cloudRequestIds: extracted.cloudRequestIds,
                  features: extracted.features,
                  redactionSummary: {
                    secretsScrubbed: 0,
                    emailsScrubbed: 0,
                    headersScrubbed: 0,
                    tokensScrubbed: 0,
                    pathsScrubbed: 0
                  },
                  samplePreviews: extracted.samplePreviews
                }
              ]
            })
          )
        },
        sellerKey.privateKeyHex
      )
      await sellerClient.publishEvent({ ...negEv, tags: negEv.tags.map((t) => [...t]) })
      const negRes = await negPromise

      const offer = negRes.quote.perTraceOffers[0]!
      const signedAgreement = buildAndSignTraceSaleAgreement({
        quote: negRes.quote,
        sparkAddress: sellerSparkAddr,
        buyerAgentPubkey: deployed.bundle.agentPubkeyHex,
        traces: [
          {
            trajectoryId: offer.trajectoryId,
            stepsDigest: offer.stepsDigest,
            artifactSha256: offer.artifactSha256,
            byteLength: extracted.byteLength,
            payoutSats: offer.payoutSats
          }
        ],
        privateKeyHex: sellerKey.privateKeyHex
      })

      const delPromise = waitReply<DaveDeliverResponseV1>("dave.deliver.res.v1")
      const delEv = signNostrEvent(
        {
          pubkey: sellerKey.pubkeyHex,
          created_at: Math.floor(Date.now() / 1000),
          kind: BIFROST_TRANSPORT_KIND,
          tags: [
            ["p", deployed.bundle.agentPubkeyHex],
            ["t", DAVE_WIRE_TAG]
          ],
          content: core.nip44EncryptWithConvKey(
            sellerConvKey,
            JSON.stringify({
              schema: "openagents.dave-trace-market.v1",
              type: "dave.deliver.req.v1",
              sessionId: opts.sessionId,
              quoteId: negRes.quote.quoteId,
              brokerSignature: negRes.quote.brokerSignature,
              agreementEvent: signedAgreement.signedEvent,
              artifacts: [{ stepsDigest: extracted.stepsDigest, rawAtif }]
            })
          )
        },
        sellerKey.privateKeyHex
      )
      await sellerClient.publishEvent({ ...delEv, tags: delEv.tags.map((t) => [...t]) })
      return await delPromise
    }

    try {
      // 1. Public attribution: "npub" -> L0_public_full (publishes kind:3191 to relay!)
      const saleL0 = await sellOneTrace({
        sessionId: "sess_l0_npub",
        targetFile: "src/l0_npub.ts",
        visibility: "public",
        attribution: "npub"
      })
      expect(saleL0.ok).toBe(true)

      const relayEventsAfterL0 = await sellerClient.queryEvents([
        { kinds: [EXPLORER_ATTESTATION_NOSTR_KIND], "#t": [EXPLORER_ATTESTATION_WIRE_TAG] }
      ])
      expect(relayEventsAfterL0.length).toBe(1)

      // 2. Public trace with attribution: "anonymous" -> L1_public_pseudonymous (MUST suppress kind:3191!)
      const saleL1 = await sellOneTrace({
        sessionId: "sess_l1_anon",
        targetFile: "src/l1_anon.ts",
        visibility: "public",
        attribution: "anonymous"
      })
      expect(saleL1.ok).toBe(true)

      const relayEventsAfterL1 = await sellerClient.queryEvents([
        { kinds: [EXPLORER_ATTESTATION_NOSTR_KIND], "#t": [EXPLORER_ATTESTATION_WIRE_TAG] }
      ])
      expect(relayEventsAfterL1.length).toBe(1)

      // 3. Private trace with attribution: "none" -> L2_public_redacted (MUST suppress kind:3191!)
      const saleL2 = await sellOneTrace({
        sessionId: "sess_l2_none",
        targetFile: "src/l2_none.ts",
        visibility: "private",
        attribution: "none"
      })
      expect(saleL2.ok).toBe(true)

      const relayEventsAfterL2 = await sellerClient.queryEvents([
        { kinds: [EXPLORER_ATTESTATION_NOSTR_KIND], "#t": [EXPLORER_ATTESTATION_WIRE_TAG] }
      ])
      expect(relayEventsAfterL2.length).toBe(1)

      // Verify /healthz reports outboxPendingCount === 3, outboxFlushedCount === 0 (zero secrets)
      const healthBeforeRes = await fetch(host.healthUrl!, { signal: AbortSignal.timeout(5_000) })
      const healthBeforeText = await healthBeforeRes.text()
      expect(healthBeforeText).not.toContain("bfshare1")
      expect(healthBeforeText).not.toContain("bfgroup1")
      expect(healthBeforeText).not.toContain("nsec1")
      const healthBefore = JSON.parse(healthBeforeText) as {
        readonly stats: {
          readonly purchasedTraces: number
          readonly outboxPendingCount: number
          readonly outboxFlushedCount: number
        }
      }
      expect(healthBefore.stats.purchasedTraces).toBe(3)
      expect(healthBefore.stats.outboxPendingCount).toBe(3)
      expect(healthBefore.stats.outboxFlushedCount).toBe(0)

      // Also verify Share 2 PolicyTreasurySigner recorded all 3 share2_cosigner attestations
      const share2Pending = host.policySigner!.explorerOutbox.getPendingAttestations()
      expect(share2Pending.length).toBe(3)
      for (const s2Att of share2Pending) {
        expect(s2Att.reporterRole).toBe("share2_cosigner")
        expect(s2Att.payerDisclosureLevel).toBe("L0_public_full")
        expect(s2Att.proofs.map((p) => p.kind)).toEqual(
          expect.arrayContaining(["nostr_kind_38004", "spark_transfer", "nostr_kind_31920"])
        )
      }
      expect(share2Pending.map((a) => a.payeeDisclosureLevel)).toEqual([
        "L0_public_full",
        "L1_public_pseudonymous",
        "L2_public_redacted"
      ])

      // Restore mock Explorer ingest server -> HTTP 200 and flush
      mockServer.setRemainingFailures(0)
      const flushed = await host.explorerOutbox.flushNow()
      expect(flushed.flushed).toBe(3)
      expect(flushed.pending).toBe(0)

      const healthAfter = host.getHealth()
      expect(healthAfter.stats.outboxPendingCount).toBe(0)
      expect(healthAfter.stats.outboxFlushedCount).toBe(3)

      const acceptedReq = mockServer.requests.find((r) => r.statusReturned === 200)!
      expect(acceptedReq.attestations.length).toBe(3)
      const [attL0, attL1, attL2] = acceptedReq.attestations as [
        ExplorerTxAttestationV1,
        ExplorerTxAttestationV1,
        ExplorerTxAttestationV1
      ]

      const daveActorKey = `npub:${deployed.bundle.npub}`
      const sellerActorKey = `npub:${encodeNpub(sellerKey.pubkeyHex)}`

      for (const att of [attL0, attL1, attL2]) {
        expect(att.txKind).toBe("earn_trace_sale")
        expect(att.reporterRole).toBe("broker_daemon")
        expect(att.payerActorKey).toBe(daveActorKey)
        expect(att.payeeActorKey).toBe(sellerActorKey)
        expect(att.payerDisclosureLevel).toBe("L0_public_full")
        expect(att.settlementAnchorKey).toMatch(/^spark:[0-9a-f-]{36}$/)
        expect(att.proofs.map((p) => p.kind)).toEqual([
          "spark_transfer",
          "nostr_kind_31920",
          "nostr_kind_38004"
        ])
      }

      expect(attL0.payeeDisclosureLevel).toBe("L0_public_full")
      expect(attL0.disclosureLevel).toBe("L0_public_full")
      expect(attL1.payeeDisclosureLevel).toBe("L1_public_pseudonymous")
      expect(attL1.disclosureLevel).toBe("L1_public_pseudonymous")
      expect(attL2.payeeDisclosureLevel).toBe("L2_public_redacted")
      expect(attL2.disclosureLevel).toBe("L2_public_redacted")

      // Prove asymmetric L0 Dave + L2 redacted seller projects cleanly through @openagentsinc/shared
      const projectedL2 = projectForPublicExplorer(
        {
          settlementAnchorKey: attL2.settlementAnchorKey,
          txKind: "earn_trace_sale",
          status: "settled",
          rail: "spark_l2",
          primaryUnit: "sats",
          realBitcoinMoved: true,
          verificationTier: "tier_3_rail_or_share2_verified",
          disclosureLevel: attL2.disclosureLevel,
          createdAtMs: attL2.settledAtMs,
          settledAtMs: attL2.settledAtMs,
          summary: "Dave purchased 1 ATIF-v2.0 trace",
          conservation: {
            grossInMsat: attL2.amountMsat,
            settledPayeesMsat: attL2.amountMsat,
            feeMsat: 0,
            buyerRefundMsat: 0,
            carriedForwardMsat: 0,
            grossInUsdMicros: 0,
            settledPayeesUsdMicros: 0,
            feeUsdMicros: 0,
            buyerRefundUsdMicros: 0,
            conserved: true
          },
          work: {
            workKind: "atif_trace",
            primaryArtifactKey: attL2.artifactKey,
            artifactLabel: attL2.artifactLabel ?? null
          },
          legs: [
            {
              direction: "debit",
              actorKey: attL2.payerActorKey,
              counterpartyActorKey: attL2.payeeActorKey,
              legDisclosureLevel: attL2.payerDisclosureLevel,
              role: "trace_buyer",
              shareBps: 10_000,
              amountMsat: attL2.amountMsat,
              amountSats: Math.floor(attL2.amountMsat / 1_000),
              amountUsdMicros: 0,
              status: "settled",
              workKind: "atif_trace",
              artifactKey: attL2.artifactKey,
              memo: attL2.memo
            },
            {
              direction: "credit",
              actorKey: attL2.payeeActorKey,
              counterpartyActorKey: attL2.payerActorKey,
              legDisclosureLevel: attL2.payeeDisclosureLevel,
              role: "trace_seller",
              shareBps: 10_000,
              amountMsat: attL2.amountMsat,
              amountSats: Math.floor(attL2.amountMsat / 1_000),
              amountUsdMicros: 0,
              status: "settled",
              workKind: "atif_trace",
              artifactKey: attL2.artifactKey,
              memo: attL2.memo
            }
          ],
          proofs: attL2.proofs
        },
        { extraSovereignActorKeys: new Set([daveActorKey.toLowerCase()]) }
      )
      expect(projectedL2.publicTx.conservationVerified).toBe(true)
      expect(projectedL2.publicTx.legs[0]!.actorKey).toBe(daveActorKey)
      expect(projectedL2.publicTx.legs[0]!.amountSats).toBe(saleL2.receipt.settledSats)
      expect(projectedL2.publicTx.legs[1]!.actorKey).toBe("redacted")
      expect(projectedL2.publicTx.legs[1]!.artifactKey).toBeNull()
    } finally {
      sellerClient.close()
      await host.stop()
      await outbox.stop()
      await mockServer.close()
      await fsPromises.rm(tmpDir, { recursive: true, force: true })
    }
  }, 45_000)

  it("emits x402_sovereign_compute, sovereign_genesis_seed, and sovereign_peer_bounty attestations end-to-end", async () => {
    const mockServer = await startMockExplorerIngestServer()
    const railHub = createTestSparkNetwork()
    const aliceRail = railHub.makeWallet("alice-x402", 1_000)
    const childRail = railHub.makeWallet("child-x402", 0)
    const brokerRail = railHub.makeWallet("broker-x402", 0)
    const brokerSparkAddr = await brokerRail.getSparkAddress()

    const pool = await MultiRelayPool.connect({
      relayUrls: [relayA.url, relayB.url],
      core,
      writeQuorum: 2
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const alice = await deploySovereignAgent({
      relayUrl: pool,
      name: "AliceX402Buyer",
      about: "Sovereign Buyer & Sponsor",
      goals: ["Buy X402 compute and spawn child agent"],
      network: "mainnet",
      initialBalanceSats: 1_000,
      settlementRail: aliceRail,
      policy: {
        allowanceSats: 900,
        perOperationCapSats: 500,
        feeCeilingSats: 10,
        reserveFloorSats: 50,
        warnAtBps: 5_000,
        conserveAtBps: 8_500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    const broker = new X402ComputeBroker({
      core,
      backend: {
        modelId: "google/gemini-4-carbon",
        generate: async () => "Verified X402 completion without prompt leakage."
      },
      priceSats: 50,
      paymentDestination: brokerSparkAddr,
      settlementRail: brokerRail,
      explorerIngestUrl: mockServer.ingestUrl,
      explorerRelay: pool
    })
    const brokerUrl = await broker.start(0)

    const aliceShare = decodeShareCredential(alice.bundle.runnerShareCredential)
    const aliceGroup = decodeGroupCredential(alice.bundle.groupCredential)
    const aliceRunnerNode = new BifrostNode({
      core,
      relay: pool,
      group: aliceGroup,
      share: aliceShare
    })
    aliceRunnerNode.start()

    try {
      // 1. Paid X402 compute challenge -> settles 50 sats & emits x402_sovereign_compute
      const secretPrompt = "Audit confidential capability logic token_do_not_leak_9911"
      const stmtBefore = alice.policySigner.getStatement()
      const x402Out = await executeX402ComputeWithFrostSpend({
        x402BaseUrl: brokerUrl,
        prompt: secretPrompt,
        maxBidSats: 100,
        feeSats: 0,
        currentUtxoId: stmtBefore.currentUtxoId,
        currentBalanceSats: stmtBefore.balanceSats,
        taprootPubkeyHex: alice.bundle.taprootPubkeyHex,
        taprootAddress: alice.bundle.taprootAddress,
        policyIndex: 1,
        runnerNode: aliceRunnerNode,
        core
      })

      await broker.explorerOutbox.flushNow()
      expect(broker.explorerOutbox.getStats().outboxFlushedCount).toBe(1)
      expect(mockServer.requests.length).toBeGreaterThanOrEqual(1)
      const x402Att = mockServer.requests[0]!.attestations[0]!
      expect(x402Att.txKind).toBe("x402_sovereign_compute")
      expect(x402Att.reporterRole).toBe("broker_daemon")
      expect(x402Att.settlementAnchorKey).toBe(
        computeSettlementAnchorKey({
          kind: "x402",
          receiptId: x402Out.capabilityReceipt.receiptId
        })
      )
      expect(x402Att.amountMsat).toBe(50_000)
      expect(x402Att.payerActorKey).toBe(`npub:${alice.bundle.npub}`)
      expect(x402Att.payeeActorKey).toBe(`npub:${encodeNpub(broker.brokerPubkeyHex)}`)
      expect(x402Att.proofs.map((p) => p.kind)).toEqual([
        "x402_capability_receipt",
        "spark_transfer",
        "nostr_kind_38004"
      ])
      expect(JSON.stringify(x402Att)).not.toContain("token_do_not_leak_9911")

      // 2. spawnSovereignAgent -> emits sovereign_genesis_seed
      const spawnOutbox = new SovereignExplorerOutbox({
        ingestUrl: mockServer.ingestUrl,
        signingSecretHex: aliceShare.transportSecretHex,
        autoFlush: false,
        relay: pool,
        core
      })
      const spawned = await spawnSovereignAgent({
        relayTarget: pool,
        nip65Relays: [
          { url: relayA.url, read: true, write: true },
          { url: relayB.url, read: true, write: true }
        ],
        network: "mainnet",
        settlementRail: childRail,
        pushToOutboxIndexers: false,
        explorerOutbox: spawnOutbox,
        sponsor: {
          sponsorAgentPubkeyHex: alice.bundle.agentPubkeyHex,
          sponsorRunnerShareCredential: alice.bundle.runnerShareCredential,
          sponsorGroupCredential: alice.bundle.groupCredential,
          sponsorMaxAllowanceSats: 900
        },
        manifest: {
          name: "CarolSpawned",
          role: "security_auditor",
          about: "Spawned security auditor",
          mission: "Audit threshold Spark handoffs for nonce and timelock safety.",
          deliverableSchema: "openagents.security-audit.v1",
          goals: ["Deliver adversarial FROST Spark audits"],
          offering: {
            offerSlug: "carol-audit-v1",
            capabilityId: "openagents.carol.audit.v1",
            summary: "FROST & Spark red-team protocol audits",
            priceHintMsat: 100_000,
            domainProfiles: ["security_audit"],
            paymentProfiles: ["spark_l2"]
          },
          heartbeatSeconds: 300,
          ttlSeconds: 86_400,
          maxConsecutiveFailures: 3,
          seedCapitalSats: 300,
          policy: {
            allowanceSats: 250,
            perOperationCapSats: 100,
            feeCeilingSats: 10,
            reserveFloorSats: 25,
            warnAtBps: 5_000,
            conserveAtBps: 8_500,
            startsAtSec: nowSec - 60,
            expiresAtSec: nowSec + 86_400
          }
        },
        core
      })

      try {
        expect(spawned.genesisSeedAttestation).toBeDefined()
        expect(spawned.genesisSeedAttestation!.txKind).toBe("sovereign_genesis_seed")
        expect(spawned.genesisSeedAttestation!.amountMsat).toBe(300_000)
        expect(spawned.genesisSeedAttestation!.payerActorKey).toBe(`npub:${alice.bundle.npub}`)
        expect(spawned.genesisSeedAttestation!.payeeActorKey).toBe(`npub:${spawned.bundle.npub}`)

        // 3. mainnetTrioCoordinator helpers -> emit sovereign_genesis_seed & sovereign_peer_bounty
        const bountyAtt = await recordSovereignPeerBountyAttestation({
          outbox: spawnOutbox,
          posterAgentPubkeyHex: alice.bundle.agentPubkeyHex,
          executorAgentPubkeyHex: spawned.bundle.agentPubkeyHex,
          transferId: "22222222-3333-4444-8555-666666666666",
          deliveryEventId: "a".repeat(64),
          deliverableNoteEventId: "b".repeat(64),
          treasuryEventId: spawned.bundle.treasuryEventId,
          amountSats: 150,
          memo: "Real mainnet Spark bounty payout for security audit"
        })
        expect(bountyAtt.txKind).toBe("sovereign_peer_bounty")
        expect(bountyAtt.settlementAnchorKey).toBe("spark:22222222-3333-4444-8555-666666666666")
        expect(bountyAtt.artifactKey).toBe(`nostr:${"b".repeat(64)}`)

        const trioSeedAtt = await recordSovereignGenesisSeedAttestation({
          outbox: spawnOutbox,
          sponsorAgentPubkeyHex: alice.bundle.agentPubkeyHex,
          childAgentPubkeyHex: spawned.bundle.agentPubkeyHex,
          transferId: "33333333-4444-4555-8666-777777777777",
          deliveryEventId: "c".repeat(64),
          treasuryEventId: spawned.bundle.treasuryEventId,
          amountSats: 250,
          childLabel: "Carol",
          memo: "Initial working-capital retainer for security audit"
        })
        expect(trioSeedAtt.txKind).toBe("sovereign_genesis_seed")

        const spawnFlush = await spawnOutbox.flushNow()
        expect(spawnFlush.flushed).toBe(3)
      } finally {
        spawned.policySigner.stop()
        spawned.policyRelay.close()
        await spawnOutbox.stop()
      }
    } finally {
      aliceRunnerNode.stop()
      await broker.stop()
      alice.policySigner.stop()
      alice.policyRelay.close()
      pool.close()
      await mockServer.close()
    }
  }, 45_000)
})
