import crypto from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  buildAndSignTraceSaleAgreement,
  extractAtifValuationFeatures
} from "@openagentsinc/shared/trace-broker.ts"
import {
  generateNostrKeypair,
  signNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  assertOpenAgentsGatewayForGoogleModel,
  backfillCanonicalEventsToPool,
  BIFROST_TRANSPORT_KIND,
  computeEventSetDigest,
  DAVE_WIRE_TAG,
  DavePolicyLedger,
  DaveSovereignBrokerDaemon,
  deploySovereignAgent,
  type DaveDeliverResponseV1,
  type DaveNegotiateResponseV1,
  type EmbeddedNostrRelay,
  LegacyNip90IngressAdapter,
  MultiRelayPool,
  NIP65_KIND_RELAY_LIST,
  NIP90_KIND_FEEDBACK,
  NIP90_KIND_TEXT_GEN_REQ,
  NostrRelayClient,
  parseNip65RelayList,
  runStatelessSovereignTick,
  SOV_KIND_PROFILE,
  SOV_KIND_SPARK_VAULT,
  SOV_KIND_STATE,
  SovereignCoreEngine,
  spawnSovereignAgent,
  startEmbeddedNostrRelay,
  type SovereignSettlementRail,
  X402ComputeBroker
} from "../src/sovereign/index.ts"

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
        const paymentId = `pay-${crypto.randomUUID()}`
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

function buildCleanAtifJsonl(sessionName: string): string {
  const records = [
    {
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-20T22:00:00Z"
      }
    },
    {
      type: "session",
      session_id: sessionName,
      session: {
        start_time: "2026-12-20T21:55:00Z",
        end_time: "2026-12-20T22:00:00Z",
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
        start_time: "2026-12-20T21:55:00Z",
        end_time: "2026-12-20T22:00:00Z",
        step_count: 4,
        first_step_id: 1,
        agent: {
          name: "psionic-code",
          version: "0.5.0",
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
        start_time: "2026-12-20T21:55:00Z",
        end_time: "2026-12-20T21:55:01Z",
        content: [
          {
            type: "text",
            text: "Fix multi-relay Effect Context.Service quorum handler in $WORKSPACE"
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
        start_time: "2026-12-20T21:56:00Z",
        end_time: "2026-12-20T21:56:05Z",
        content: [
          { type: "text", text: "Running vitest suite with Context.Service" },
          { type: "action", action_id: "c1" }
        ],
        actions: [
          {
            action_id: "c1",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            errored: true,
            output: [{ type: "text", text: "FAIL src/pool.test.ts - exit code 1" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 1 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100, response_id: "req_oa_live_001" }
      }
    },
    {
      type: "step",
      session_id: sessionName,
      trajectory_id: `traj_${sessionName}`,
      step: {
        step_id: 3,
        source: "agent",
        start_time: "2026-12-20T21:57:00Z",
        end_time: "2026-12-20T21:57:04Z",
        content: [
          { type: "text", text: "Applying quorum retry fix in src/pool.ts" },
          { type: "action", action_id: "c2" }
        ],
        actions: [
          {
            action_id: "c2",
            type: "tool",
            name: "edit_file",
            arguments: { path: "$WORKSPACE/src/pool.ts" },
            output: [{ type: "text", text: "Applied edit" }],
            canonical: {
              type: "file_write",
              file_write: { path: "$WORKSPACE/src/pool.ts", operation: "edit" }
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
        start_time: "2026-12-20T21:58:00Z",
        end_time: "2026-12-20T21:58:06Z",
        content: [
          { type: "text", text: "Re-running vitest suite" },
          { type: "action", action_id: "c3" }
        ],
        actions: [
          {
            action_id: "c3",
            type: "tool",
            name: "bash",
            arguments: { command: "pnpm test" },
            output: [{ type: "text", text: "PASS src/pool.test.ts" }],
            canonical: {
              type: "shell_command",
              shell_command: { command: "pnpm test", exit_code: 0 }
            }
          }
        ],
        metrics: { input_tokens: 300, output_tokens: 100 }
      }
    }
  ]
  return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`
}

describe("Multi-Relay NIP-65 Pool, Blackhole Failover, X402 Compute, Lineage Spawning & Dave Trace Broker (#14961-#14964)", () => {
  const core = SovereignCoreEngine.loadSync()
  let relayA: EmbeddedNostrRelay
  let relayB: EmbeddedNostrRelay
  let relayC: EmbeddedNostrRelay

  beforeAll(async () => {
    relayA = await startEmbeddedNostrRelay({ core })
    relayB = await startEmbeddedNostrRelay({ core })
    relayC = await startEmbeddedNostrRelay({ core })
  })

  afterAll(async () => {
    await Promise.all([relayA.close(), relayB.close(), relayC.close()])
  })

  it("enforces OpenAgents API gateway routing for Google/Gemini models and blocks direct upstream Google endpoints", () => {
    expect(() =>
      assertOpenAgentsGatewayForGoogleModel(
        "https://openagents.com/api/v1",
        "google/gemini-4-carbon"
      )
    ).not.toThrow()
    expect(() =>
      assertOpenAgentsGatewayForGoogleModel(
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "google/gemini-4-carbon"
      )
    ).toThrow(/forbidden/i)
    expect(() =>
      assertOpenAgentsGatewayForGoogleModel(
        "https://us-central1-aiplatform.googleapis.com/v1",
        "google/gemini-3.8-flash"
      )
    ).toThrow(/forbidden/i)
  })

  it("blocks kind:38005 NIP-VAULT seed backups on public multi-relay pools and survives primary relay blackhole mid-execution with X402 compute", async () => {
    const railHub = createTestSparkNetwork()
    const aliceRail = railHub.makeWallet("alice", 1_000)
    const x402Rail = railHub.makeWallet("x402", 200)

    const x402 = new X402ComputeBroker({
      core,
      priceSats: 50,
      paymentDestination: await x402Rail.getSparkAddress(),
      settlementRail: x402Rail,
      backend: {
        modelId: "google/gemini-4-carbon",
        generate: async (prompt) =>
          `X402-CARBON-OK (${prompt.includes("Tick: #2") ? "failover-tick2" : "initial-tick1"})`
      }
    })
    await x402.start()

    const poolPolicy = await MultiRelayPool.connect({
      relayUrls: [relayA.url, relayB.url, relayC.url],
      core,
      writeQuorum: 2,
      allowNipVaultOnLoopbackOnly: false
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const alice = await deploySovereignAgent({
      relayUrl: poolPolicy,
      name: "AliceMultiRelay",
      about: "Protocol Architect on unstoppable multi-relay FROSTR",
      goals: ["Eliminate single-relay SPOF"],
      network: "mainnet",
      initialBalanceSats: 1_000,
      settlementRail: aliceRail,
      policy: {
        allowanceSats: 900,
        perOperationCapSats: 400,
        feeCeilingSats: 10,
        reserveFloorSats: 100,
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    try {
      // 1. Public multi-relay pool strictly refuses kind: 38005 NIP-VAULT seed backups!
      const fakeVaultEv = core.signNostrEventSingleKey("11".repeat(32), {
        created_at: nowSec,
        kind: SOV_KIND_SPARK_VAULT,
        tags: [["d", "spark-vault"]],
        content: "encrypted-seed-envelope"
      })
      await expect(poolPolicy.publishEvent(fakeVaultEv)).rejects.toThrow(/38005|NIP-VAULT|public/i)

      // 2. Verify replication across all 3 relays
      const rep1 = await poolPolicy.verifyReplicationAcrossRelays([
        { authors: [alice.bundle.agentPubkeyHex], kinds: [SOV_KIND_PROFILE, SOV_KIND_STATE] }
      ])
      expect(rep1.every((r) => r.eventCount >= 2)).toBe(true)
      expect(new Set(rep1.map((r) => r.setDigest)).size).toBe(1)

      // 3. Tick #1 over X402 HTTP 402 + NIP-98 + 2-of-3 FROST Spark settlement
      const runnerPool1 = await MultiRelayPool.connect({
        relayUrls: [relayA.url, relayB.url, relayC.url],
        core,
        writeQuorum: 2
      })
      const tick1 = await runStatelessSovereignTick({
        relayUrl: runnerPool1,
        runnerShareCredential: alice.bundle.runnerShareCredential,
        x402Url: x402.url,
        feeSats: 0,
        core
      })
      runnerPool1.close()
      expect(tick1.computeRail).toBe("x402")
      expect(tick1.spentSats).toBe(50)
      expect(tick1.remainingBalanceSats).toBe(950)
      expect(tick1.realBitcoinMoved).toBe(true)
      expect(await x402Rail.syncAndGetBalanceSats()).toBe(250)

      // 4. BLACKHOLE Relay A completely on BOTH policy signer and runner pools!
      poolPolicy.blackholeRelay(relayA.url)
      const runnerPool2 = await MultiRelayPool.connect({
        relayUrls: [relayA.url, relayB.url, relayC.url],
        core,
        writeQuorum: 2
      })
      runnerPool2.blackholeRelay(relayA.url)

      // Tick #2 succeeds seamlessly across Relays B & C despite Relay A being 100% dead!
      const tick2 = await runStatelessSovereignTick({
        relayUrl: runnerPool2,
        runnerShareCredential: alice.bundle.runnerShareCredential,
        x402Url: x402.url,
        feeSats: 0,
        core
      })
      expect(tick2.tickNumber).toBe(2)
      expect(tick2.remainingBalanceSats).toBe(900)
      expect(tick2.dvmResponseText).toContain("failover-tick2")
      expect(tick2.publishedNoteConfirmedRelays).not.toContain(relayA.url)
      expect(tick2.publishedNoteConfirmedRelays.length).toBe(2)

      // 5. Monotonic state version fence observed on Policy Signer + backfill recovery onto Relay A
      expect(alice.policySigner.highestObservedStateVersion).toBeGreaterThanOrEqual(2)

      await poolPolicy.restoreRelay(relayA.url)
      const sourceEvents = relayB
        .storedEvents()
        .filter(
          (e) =>
            e.pubkey === alice.bundle.agentPubkeyHex &&
            [SOV_KIND_PROFILE, SOV_KIND_STATE, 1].includes(e.kind)
        )
      const bf = await backfillCanonicalEventsToPool({
        events: sourceEvents,
        targetPool: poolPolicy
      })
      expect(bf.replicated).toBeGreaterThanOrEqual(3)
      const digestB = computeEventSetDigest(
        relayB
          .storedEvents()
          .filter(
            (e) =>
              e.pubkey === alice.bundle.agentPubkeyHex &&
              [SOV_KIND_PROFILE, SOV_KIND_STATE, 1].includes(e.kind)
          )
      )
      const digestA = computeEventSetDigest(
        relayA
          .storedEvents()
          .filter(
            (e) =>
              e.pubkey === alice.bundle.agentPubkeyHex &&
              [SOV_KIND_PROFILE, SOV_KIND_STATE, 1].includes(e.kind)
          )
      )
      expect(digestA).toBe(digestB)

      runnerPool2.close()
    } finally {
      alice.policySigner.stop()
      poolPolicy.close()
      await x402.stop()
    }
  }, 45_000)

  it("refuses deprecated NIP-04 payloads on LegacyNip90IngressAdapter while serving external legacy NIP-90 clients", async () => {
    const dvmClient = await NostrRelayClient.connect(relayB.url, core)
    const adapter = new LegacyNip90IngressAdapter({
      core,
      relay: dvmClient,
      priceSats: 25,
      backend: {
        modelId: "legacy-ingress-test",
        generate: async () => "LEGACY-OK"
      }
    })
    adapter.start()

    const extKey = generateNostrKeypair()
    const extClient = await NostrRelayClient.connect(relayB.url, core)
    try {
      const signedNip04 = signNostrEvent(
        {
          pubkey: extKey.pubkeyHex,
          created_at: Math.floor(Date.now() / 1000),
          kind: NIP90_KIND_TEXT_GEN_REQ,
          tags: [
            ["p", adapter.dvmPubkeyHex],
            ["encrypted", "nip04"]
          ],
          content: "deadbeef==?iv=0123456789abcdef"
        },
        extKey.privateKeyHex
      )
      const nip04Req = {
        ...signedNip04,
        tags: signedNip04.tags.map((t) => [...t])
      }

      const feedbackPromise = new Promise<{ status: string; detail: string }>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Timed out awaiting NIP-04 refusal")),
          5_000
        )
        const sub = extClient.subscribe(
          [{ kinds: [NIP90_KIND_FEEDBACK], "#p": [extKey.pubkeyHex] }],
          (ev) => {
            const eTag = ev.tags.find((t) => t[0] === "e")?.[1]
            if (eTag !== nip04Req.id) return
            const st = ev.tags.find((t) => t[0] === "status")
            clearTimeout(timer)
            sub.close()
            resolve({ status: st?.[1] ?? "", detail: st?.[2] ?? "" })
          }
        )
      })
      await extClient.publishEvent(nip04Req)
      const fb = await feedbackPromise
      expect(fb.status).toBe("error")
      expect(fb.detail).toMatch(/NIP-04.*refused/i)
    } finally {
      extClient.close()
      adapter.stop()
      dvmClient.close()
    }
  })

  it("spawns Sovereign Agent #4 (Dave) with Alice's lineage sponsorship and executes end-to-end NIP-44 trace negotiation + Spark L2 settlement", async () => {
    const railHub = createTestSparkNetwork()
    const aliceRail = railHub.makeWallet("alice-sponsor", 800)
    const daveRail = railHub.makeWallet("dave-broker", 0)
    const sellerRail = railHub.makeWallet("psionic-seller", 150)

    const pool = await MultiRelayPool.connect({
      relayUrls: [relayB.url, relayC.url],
      core,
      writeQuorum: 2
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const alice = await deploySovereignAgent({
      relayUrl: pool,
      name: "AliceSponsor",
      about: "Protocol Architect sponsoring Dave",
      goals: ["Spawn Sovereign Agent #4 Dave"],
      network: "mainnet",
      initialBalanceSats: 800,
      settlementRail: aliceRail,
      policy: {
        allowanceSats: 700,
        perOperationCapSats: 600,
        feeCeilingSats: 10,
        reserveFloorSats: 100,
        warnAtBps: 5000,
        conserveAtBps: 8500,
        startsAtSec: nowSec - 60,
        expiresAtSec: nowSec + 86_400
      },
      core
    })

    const daveLedger = new DavePolicyLedger({
      maxPerTraceSats: 120,
      minPayableSats: 15,
      payoutScaleFactor: 0.25
    })

    const spawnedDave = await spawnSovereignAgent({
      relayTarget: pool,
      nip65Relays: [
        { url: relayB.url, read: true, write: true },
        { url: relayC.url, read: true, write: true }
      ],
      network: "mainnet",
      settlementRail: daveRail,
      customSpendValidator: daveLedger.createShare2SpendValidator(),
      pushToOutboxIndexers: false,
      sponsor: {
        sponsorAgentPubkeyHex: alice.bundle.agentPubkeyHex,
        sponsorRunnerShareCredential: alice.bundle.runnerShareCredential,
        sponsorGroupCredential: alice.bundle.groupCredential,
        sponsorMaxAllowanceSats: 700
      },
      manifest: {
        name: "Dave",
        role: "trace_data_broker",
        about: "Autonomous Bitcoin Trace Data Broker buying redacted ATIF-v2.0 coding traces",
        mission:
          "Purchase verified ATIF-v2.0 coding trajectories under deterministic Share 2 anti-farming & secret-tripwire caps.",
        deliverableSchema: "openagents.trace-sale-agreement.v1",
        goals: ["Acquire high-signal verified ATIF-v2.0 coding traces with zero secret leakage"],
        offering: {
          offerSlug: "dave-trace-demand-v1",
          capabilityId: "openagents.dave.trace-broker.v1",
          summary: "Instant zero-fee Spark L2 sats for tripwire-clean ATIF-v2.0 sessions",
          priceHintMsat: null,
          domainProfiles: ["trace_broker", "atif_v2"],
          paymentProfiles: ["spark_l2", "spark_bolt11"],
          categories: ["effect-v4", "error-recovery"]
        },
        heartbeatSeconds: 300,
        ttlSeconds: 86_400 * 14,
        maxConsecutiveFailures: 3,
        seedCapitalSats: 500,
        policy: {
          allowanceSats: 450,
          perOperationCapSats: 200,
          feeCeilingSats: 10,
          reserveFloorSats: 50,
          warnAtBps: 5000,
          conserveAtBps: 8500,
          startsAtSec: nowSec - 60,
          expiresAtSec: nowSec + 86_400
        }
      },
      core
    })

    const daveDaemon = await DaveSovereignBrokerDaemon.start({
      relayTarget: pool,
      groupCredential: spawnedDave.bundle.groupCredential,
      runnerShareCredential: spawnedDave.bundle.runnerShareCredential,
      ledger: daveLedger,
      llmBackend: {
        modelId: "google/gemini-4-carbon",
        generate: async () =>
          "Great error-recovery arc in Effect v4; licensing as public CC-BY-4.0 earns our +25% open-dataset multiplier."
      },
      core
    })

    const sellerKey = generateNostrKeypair()
    const sellerClient = await NostrRelayClient.connect(relayB.url, core)

    try {
      // Verify sponsor transfer moved 500 sats from Alice -> Dave (`800 -> 300`, `0 -> 500`)
      expect(await aliceRail.syncAndGetBalanceSats()).toBe(300)
      expect(await daveRail.syncAndGetBalanceSats()).toBe(500)
      expect(spawnedDave.lineage.sponsorPubkeyHex).toBe(alice.bundle.agentPubkeyHex)

      // Verify Dave's NIP-65 kind:10002 relay list on Relay C
      const nip65Evs = await pool.queryEvents([
        { authors: [spawnedDave.bundle.agentPubkeyHex], kinds: [NIP65_KIND_RELAY_LIST] }
      ])
      expect(nip65Evs.length).toBe(1)
      expect(parseNip65RelayList(nip65Evs[0]!).map((r) => r.url)).toEqual([relayB.url, relayC.url])

      // Seller prepares an ATIF-v2.0 trace and negotiates with Dave over NIP-44 kind:3188
      const rawAtif = buildCleanAtifJsonl("dave-sale-01")
      const extracted = extractAtifValuationFeatures(rawAtif)
      const sessionId = "sess-dave-e2e-1"
      const sellerSparkAddr = await sellerRail.getSparkAddress()

      const sellerConvKey = core.singleConversationKey(
        sellerKey.privateKeyHex,
        spawnedDave.bundle.agentPubkeyHex
      )

      const waitForDaveReply = <T>(expectedType: string): Promise<T> =>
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
              if (ev.pubkey !== spawnedDave.bundle.agentPubkeyHex) return
              try {
                const plain = core.nip44DecryptWithConvKey(sellerConvKey, ev.content)
                const parsed = JSON.parse(plain) as {
                  sessionId?: string
                  type?: string
                  code?: string
                  message?: string
                }
                if (parsed.sessionId === sessionId) {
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
                }
              } catch {
                // ignore unrelated frames
              }
            }
          )
        })

      const negResPromise = waitForDaveReply<DaveNegotiateResponseV1>("dave.negotiate.res.v1")
      const negPlain = JSON.stringify({
        schema: "openagents.dave-trace-market.v1",
        type: "dave.negotiate.req.v1",
        sessionId,
        sellerMessage:
          "Selling 1 verified Effect v4 multi-relay bugfix trajectory under public CC-BY-4.0.",
        visibility: "public",
        attribution: "npub",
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
      const signedNeg = signNostrEvent(
        {
          pubkey: sellerKey.pubkeyHex,
          created_at: Math.floor(Date.now() / 1000),
          kind: BIFROST_TRANSPORT_KIND,
          tags: [
            ["p", spawnedDave.bundle.agentPubkeyHex],
            ["t", DAVE_WIRE_TAG]
          ],
          content: core.nip44EncryptWithConvKey(sellerConvKey, negPlain)
        },
        sellerKey.privateKeyHex
      )
      await sellerClient.publishEvent({
        ...signedNeg,
        tags: signedNeg.tags.map((t) => [...t])
      })

      const negRes = await negResPromise
      expect(negRes.quote.totalPayoutSats).toBeGreaterThan(0)
      expect(negRes.daveVerifiedBalanceSats).toBe(500)
      expect(negRes.injectionDetected).toBe(false)

      // Seller signs kind:31920 TraceSaleAgreementV1 (`rail: "spark_l2"`) and delivers redacted ATIF
      const acceptedOffer = negRes.quote.perTraceOffers[0]!
      const signedBundle = buildAndSignTraceSaleAgreement({
        quote: negRes.quote,
        sparkAddress: sellerSparkAddr,
        buyerAgentPubkey: spawnedDave.bundle.agentPubkeyHex,
        traces: [
          {
            trajectoryId: acceptedOffer.trajectoryId,
            stepsDigest: acceptedOffer.stepsDigest,
            artifactSha256: acceptedOffer.artifactSha256,
            byteLength: extracted.byteLength,
            payoutSats: acceptedOffer.payoutSats
          }
        ],
        privateKeyHex: sellerKey.privateKeyHex
      })

      const deliverResPromise = waitForDaveReply<DaveDeliverResponseV1>("dave.deliver.res.v1")
      const deliverPlain = JSON.stringify({
        schema: "openagents.dave-trace-market.v1",
        type: "dave.deliver.req.v1",
        sessionId,
        quoteId: negRes.quote.quoteId,
        brokerSignature: negRes.quote.brokerSignature,
        agreementEvent: signedBundle.signedEvent,
        artifacts: [
          {
            stepsDigest: extracted.stepsDigest,
            rawAtif
          }
        ]
      })
      const signedDeliver = signNostrEvent(
        {
          pubkey: sellerKey.pubkeyHex,
          created_at: Math.floor(Date.now() / 1000),
          kind: BIFROST_TRANSPORT_KIND,
          tags: [
            ["p", spawnedDave.bundle.agentPubkeyHex],
            ["t", DAVE_WIRE_TAG]
          ],
          content: core.nip44EncryptWithConvKey(sellerConvKey, deliverPlain)
        },
        sellerKey.privateKeyHex
      )
      await sellerClient.publishEvent({
        ...signedDeliver,
        tags: signedDeliver.tags.map((t) => [...t])
      })

      const deliverRes = await deliverResPromise
      expect(deliverRes.ok).toBe(true)
      expect(deliverRes.receipt.status).toBe("settled")
      expect(deliverRes.receipt.settledSats).toBe(negRes.quote.totalPayoutSats)
      expect(await sellerRail.syncAndGetBalanceSats()).toBe(150 + negRes.quote.totalPayoutSats)
      expect(await daveRail.syncAndGetBalanceSats()).toBe(500 - negRes.quote.totalPayoutSats)
      expect(deliverRes.daveRemainingBalanceSats).toBe(500 - negRes.quote.totalPayoutSats)

      // Exact satoshi conservation across Sponsor + Dave + Seller (`800 + 150 = 950 sats`, 0 fees)
      const totalConserved =
        (await aliceRail.syncAndGetBalanceSats()) +
        (await daveRail.syncAndGetBalanceSats()) +
        (await sellerRail.syncAndGetBalanceSats())
      expect(totalConserved).toBe(950)
    } finally {
      sellerClient.close()
      await daveDaemon.stop()
      spawnedDave.policySigner.stop()
      alice.policySigner.stop()
      pool.close()
    }
  }, 45_000)
})
