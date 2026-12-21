import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError,
  formatUtcPeriodIdFromSeconds
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  emitCapabilityReceipt,
  verifyCapabilityReceiptJcs
} from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  makeDeterministicX402RailDriver,
  X402ClearingBroker,
  type X402PaymentRailDriver
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import {
  startLastHopCredentialProxy,
  type LastHopReceiptSettledEvent
} from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import { X402TurnSpendTracker } from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { SessionNonceSecretVault } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_ATIF_LINEAGE_KIND,
  NIP_ATIF_V1_SCHEMA,
  NonConvertibleXpError,
  PLUGIN_MAX_MSAT,
  PluginWireValidationError,
  validateAuthorRoyaltyV1,
  validateCapabilityPayoutV1,
  validateNipAtifLineageV1,
  validateNipXpAwardV1,
  type PluginDependencyRef
} from "@openagentsinc/shared/plugin-vnext.ts"
import { hexToBytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  createSparkWalletClient,
  DEFAULT_WALLET_SPEND_POLICY,
  type BreezSdkModule,
  type WalletSpendPolicy
} from "@openagentsinc/wallet"
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { afterEach, describe, expect, it, vi } from "vitest"
import "../src/capabilities/wallet.live.ts"
import { computeDirectoryReleaseDigest } from "../src/plugins/blobStore.ts"
import { getLiveWalletClearingBridge } from "../src/plugins/clearingRuntimeHooks.ts"
import { mintVerifierNipXpAward } from "../src/plugins/eval/promotionGate.ts"
import { approvePluginCapability, installPluginFromDirectory } from "../src/plugins/reconciler.ts"
import {
  deriveSessionGrantFromWalletPolicy,
  makeLastHopOpaqueHttpTransport
} from "../src/plugins/sessionClearingBridge.ts"
import { SessionCredentialVaultManager } from "../src/plugins/sessionCredentialVault.ts"
import { PluginSessionRuntime } from "../src/plugins/sessionRuntime.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import {
  createPsionicWalletRuntime,
  registerWalletHostEffectRunner,
  setPsionicWalletRuntimeForTesting,
  type PsionicWalletRuntime,
  type WalletRuntimeSnapshot
} from "../src/wallet/walletRuntime.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REFERENCE_PLUGINS_ROOT = path.resolve(HERE, "../plugins/reference")

const tempDirs: Array<string> = []
const activeCleanups: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  setPsionicWalletRuntimeForTesting(undefined)
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createTestWalletRuntime(initialPolicy: Partial<WalletSpendPolicy>): PsionicWalletRuntime {
  let policy: WalletSpendPolicy = {
    ...DEFAULT_WALLET_SPEND_POLICY,
    ...initialPolicy
  }
  const listeners = new Set<(snap: WalletRuntimeSnapshot) => void>()
  const getSnapshot = (): WalletRuntimeSnapshot => ({
    initialized: true,
    connected: true,
    network: "mainnet",
    balanceSats: 200_000,
    sparkAddress: "spark1pgss9hf302s89vg4ntwrchallenger",
    npub: "npub1fhccvl4axeuvxj7challenger",
    pubkeyHex: "ab".repeat(32),
    storageBackend: "file",
    lastSyncedAtMs: 1_798_500_000_000,
    policy,
    spentLast24hSats: 0,
    remainingDailySats: policy.dailySpendLimitSats,
    loading: false,
    storageDir: "/tmp/psionic-wallet-challenger1"
  })
  const emit = (): void => {
    const snap = getSnapshot()
    for (const listener of [...listeners]) {
      listener(snap)
    }
  }
  const notNeeded = () => Promise.reject(new Error("Not invoked in challenger clearing probe"))
  return {
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getBadgeText: () => "$200.00",
    refresh: async () => getSnapshot(),
    createWallet: notNeeded,
    importWallet: notNeeded,
    revealMnemonic: notNeeded,
    receive: notNeeded,
    prepareSend: notNeeded,
    send: notNeeded,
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
}

async function listenLoopbackServer(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve()
    })
  })
  activeCleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
  )
  const addr = server.address()
  if (!addr || typeof addr === "string") {
    throw new Error("Expected bound TCP loopback address")
  }
  return addr.port
}

async function sendHttpViaProxy(input: {
  readonly proxyPort: number
  readonly pathAndQuery: string
  readonly method?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly bodyText?: string | undefined
  readonly clientTimeoutMs?: number | undefined
}): Promise<{
  readonly statusCode: number
  readonly headers: http.IncomingHttpHeaders
  readonly body: string
  readonly streamAborted: boolean
}> {
  return new Promise((resolve) => {
    const bodyBuf = input.bodyText ? Buffer.from(input.bodyText, "utf8") : undefined
    const reqHeaders: http.OutgoingHttpHeaders = {
      "content-type": "application/json"
    }
    if (bodyBuf) {
      reqHeaders["content-length"] = String(bodyBuf.byteLength)
    }
    if (input.headers) {
      for (const [k, v] of Object.entries(input.headers)) {
        reqHeaders[k] = v
      }
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: input.proxyPort,
        method: input.method ?? "POST",
        path: input.pathAndQuery,
        agent: false,
        timeout: input.clientTimeoutMs ?? 10_000,
        headers: reqHeaders
      },
      (res) => {
        const chunks: Array<Buffer> = []
        let aborted = false
        res.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        res.on("aborted", () => {
          aborted = true
        })
        res.on("error", () => {
          aborted = true
          resolve({
            statusCode: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            streamAborted: true
          })
        })
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 502,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            streamAborted: aborted
          })
        })
        res.on("close", () => {
          if (!res.complete) {
            resolve({
              statusCode: res.statusCode ?? 502,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
              streamAborted: true
            })
          }
        })
      }
    )
    req.on("timeout", () => {
      req.destroy(new Error("client_timeout"))
    })
    req.on("error", (err) => {
      resolve({
        statusCode: 599,
        headers: {},
        body: err.message,
        streamAborted: true
      })
    })
    if (bodyBuf) {
      req.write(bodyBuf)
    }
    req.end()
  })
}

describe("Stage 3 Gate 2 Challenger Shard 1 — NIP-X402 Clearing Conservation, Spend-Cap Races, Refund Idempotency & Truth Gate", () => {
  it("Probe 1a: enforces exact RFC 8785 JCS msat conservation & author-royalty-v1 leg conservation across 120 odd-prime (priceMsat, depShareBps, platformShareBps) vectors and 3-way Hamilton largest-remainder ties", async () => {
    const rootSigner = generateNostrKeypair()
    const depAuthorA = "11".repeat(32)
    const depAuthorB = "22".repeat(32)
    const atifHop1Author = "33".repeat(32)
    const hop2AuthorX = "44".repeat(32)
    const hop2AuthorY = "55".repeat(32)
    const atifHop2Author = "66".repeat(32)

    const rootDigest = "aa".repeat(32)
    const depADigest = "b1".repeat(32)
    const depBDigest = "b2".repeat(32)
    const atif1Digest = "b3".repeat(32)

    // Exact 3-way Hamilton largest-remainder tie at Hop 1 (3333 bps each)
    const hop1Dependencies: ReadonlyArray<PluginDependencyRef> = [
      {
        pluginId: "openagents/dep-alpha",
        releaseDigest: depADigest,
        authorPubkey: depAuthorA,
        weightBps: 3_333
      },
      {
        pluginId: "openagents/dep-beta",
        releaseDigest: depBDigest,
        authorPubkey: depAuthorB,
        weightBps: 3_333
      },
      {
        pluginId: "atif/trace-hop1-tie",
        releaseDigest: atif1Digest,
        authorPubkey: atifHop1Author,
        weightBps: 3_333
      }
    ]

    // Hop 2 DAG from `openagents/dep-alpha` with another 3-way tie (3000 bps each = 9000 bps forwarded, 1000 bps retained)
    // plus a cyclic edge back to `openagents/root-cap` to verify cycle-safe conservation!
    const dependencyGraph = new Map<string, ReadonlyArray<PluginDependencyRef>>([
      [
        "openagents/dep-alpha",
        [
          {
            pluginId: "openagents/hop2-x",
            releaseDigest: "c1".repeat(32),
            authorPubkey: hop2AuthorX,
            weightBps: 3_000
          },
          {
            pluginId: "openagents/hop2-y",
            releaseDigest: "c2".repeat(32),
            authorPubkey: hop2AuthorY,
            weightBps: 3_000
          },
          {
            pluginId: "atif/trace-hop2-tie",
            releaseDigest: "c3".repeat(32),
            authorPubkey: atifHop2Author,
            weightBps: 3_000
          },
          {
            pluginId: "openagents/root-cap",
            releaseDigest: rootDigest,
            authorPubkey: rootSigner.pubkeyHex,
            weightBps: 1_000
          }
        ]
      ]
    ])

    const priceMsatVectors = [
      1,
      2,
      3,
      7,
      13,
      97,
      997,
      1_001,
      4_999,
      99_991,
      1_000_003,
      PLUGIN_MAX_MSAT
    ] as const

    const bpsPairs: ReadonlyArray<readonly [number, number]> = [
      [0, 0],
      [0, 10_000],
      [10_000, 0],
      [5_000, 5_000],
      [3_333, 3_333],
      [3_334, 3_333],
      [1, 9_999],
      [9_999, 1],
      [1_429, 713],
      [2_719, 1_307]
    ]

    const cumulativeSweeper = new AuthorRoyaltySweeper()
    let cumulativeExpectedAuthorPlusDepBig = 0n
    let combinationCount = 0

    for (const priceMsat of priceMsatVectors) {
      for (const [depShareBps, platformShareBps] of bpsPairs) {
        combinationCount += 1
        const paymentHash = sha256Hex(
          Buffer.from(`probe1:${combinationCount}:${priceMsat}:${depShareBps}:${platformShareBps}`)
        )
        const settledAt = 1_798_600_000 + combinationCount

        // Independent BigInt differential oracle
        const priceBig = BigInt(priceMsat)
        const oraclePlatformMsat = Number((priceBig * BigInt(platformShareBps)) / 10_000n)
        const oracleDepMsat = Number((priceBig * BigInt(depShareBps)) / 10_000n)
        const oracleAuthorMsat = priceMsat - oracleDepMsat - oraclePlatformMsat

        const emitted = emitCapabilityReceipt({
          releaseDigest: rootDigest,
          authorPubkey: rootSigner.pubkeyHex,
          paymentHash,
          priceMsat,
          depShareBps,
          platformShareBps,
          dependencies: hop1Dependencies,
          outcome: "served",
          settledAt,
          requestDigest: sha256Hex(Buffer.from(`req:${combinationCount}`)),
          signerPrivateKeyHex: rootSigner.privateKeyHex
        })

        // Verify canonical RFC 8785 JCS + Schnorr signature
        const verified = verifyCapabilityReceiptJcs(emitted.jcs, {
          requireCanonicalJcs: true,
          expectedReceiptDigest: emitted.receiptDigest,
          signatureSchnorrHex: emitted.signatureSchnorrHex,
          expectedSignerPubkey: rootSigner.pubkeyHex
        })

        expect(verified.receipt.price_msat).toBe(priceMsat)
        expect(verified.receipt.platform_msat).toBe(oraclePlatformMsat)
        expect(verified.receipt.dep_msat).toBe(oracleDepMsat)
        expect(verified.receipt.author_msat).toBe(oracleAuthorMsat)
        expect(
          verified.receipt.author_msat + verified.receipt.dep_msat + verified.receipt.platform_msat
        ).toBe(verified.receipt.price_msat)
        expect(verified.buyerRefundMsat).toBe(0)

        // Per-receipt isolated sweeper check
        const singleSweeper = new AuthorRoyaltySweeper()
        const accrual = singleSweeper.accrueCapabilityReceipt({
          receipt: verified.receipt,
          rootPluginId: "openagents/root-cap",
          dependencies: hop1Dependencies,
          dependencyGraph
        })
        expect(accrual.duplicate).toBe(false)

        let singleAccruedSumMsat = 0
        for (const delta of accrual.authorDeltasMsat.values()) {
          singleAccruedSumMsat += delta
        }
        expect(singleAccruedSumMsat).toBe(verified.receipt.author_msat + verified.receipt.dep_msat)

        // Verify 3-way tie deterministic lexical ordering on Hop 1 when dep_msat % 3 === 1 (e.g. dep_msat = 1 or 997)
        if (verified.receipt.dep_msat > 0) {
          expect(accrual.transitiveFanOut.cycleEdgesSkipped).toBeGreaterThanOrEqual(
            verified.receipt.dep_msat >= 3 ? 1 : 0
          )
          const hop2Allocated = accrual.transitiveFanOut.legs
            .filter((l) => l.hopDepth === 2)
            .reduce((s, l) => s + l.allocatedMsat, 0)
          const hop1Retained = accrual.transitiveFanOut.legs
            .filter((l) => l.hopDepth === 1)
            .reduce((s, l) => s + l.allocatedMsat, 0)
          expect(hop1Retained + hop2Allocated).toBe(verified.receipt.dep_msat)
        }

        // Accumulate into batch sweeper (skipping PLUGIN_MAX_MSAT so multi-receipt sum stays within Number.MAX_SAFE_INTEGER)
        if (priceMsat < PLUGIN_MAX_MSAT) {
          cumulativeSweeper.accrueCapabilityReceipt({
            receipt: verified.receipt,
            rootPluginId: "openagents/root-cap",
            dependencies: hop1Dependencies,
            dependencyGraph
          })
          cumulativeExpectedAuthorPlusDepBig += BigInt(
            verified.receipt.author_msat + verified.receipt.dep_msat
          )
        }
      }
    }

    expect(combinationCount).toBe(120)

    // Sweep cumulative odd-prime batch and prove exact conservation across emitted `author-royalty-v1` + sub-satoshi carry
    const batchSweep = await Effect.runPromise(
      cumulativeSweeper.sweepSettledRoyaltiesEffect({
        network: "regtest",
        periodId: formatUtcPeriodIdFromSeconds(1_798_600_500),
        verdictDigest: "dd".repeat(32)
      })
    )
    let sweptMsatBig = 0n
    for (const entry of batchSweep.entries) {
      expect(entry.authorRoyalty.amount_sat).toBe(entry.capabilityPayout.amount_sat)
      sweptMsatBig += BigInt(entry.authorRoyalty.amount_sat) * 1_000n
      expect(entry.heldAfterMsat).toBe(
        batchSweep.heldSubSatoshiMsatByAuthor.get(entry.authorPubkey) ?? 0
      )
    }
    let heldCarryBig = 0n
    for (const heldMsat of batchSweep.heldSubSatoshiMsatByAuthor.values()) {
      expect(heldMsat).toBeGreaterThan(0)
      expect(heldMsat).toBeLessThan(1_000)
      heldCarryBig += BigInt(heldMsat)
    }
    expect(sweptMsatBig + heldCarryBig).toBe(cumulativeExpectedAuthorPlusDepBig)

    // Prove 1,000 odd-prime calls (`priceMsat = 997`, `depShareBps = 3333`, `platformShareBps = 1429`)
    // drain 100% of sub-satoshi carry into `author-royalty-v1` with 0 msat residual!
    const exactDrainSweeper = new AuthorRoyaltySweeper()
    let expectedDrainTotalMsat = 0
    for (let i = 0; i < 1_000; i += 1) {
      const env = emitCapabilityReceipt({
        releaseDigest: rootDigest,
        authorPubkey: rootSigner.pubkeyHex,
        paymentHash: sha256Hex(Buffer.from(`drain-997:${i}`)),
        priceMsat: 997,
        depShareBps: 3_333,
        platformShareBps: 1_429,
        dependencies: hop1Dependencies,
        outcome: "served",
        settledAt: 1_798_700_000 + i
      })
      exactDrainSweeper.accrueCapabilityReceipt({
        receipt: env.receipt,
        rootPluginId: "openagents/root-cap",
        dependencies: hop1Dependencies,
        dependencyGraph
      })
      expectedDrainTotalMsat += env.receipt.author_msat + env.receipt.dep_msat
    }
    const drainSweep = await Effect.runPromise(
      exactDrainSweeper.sweepSettledRoyaltiesEffect({
        network: "regtest",
        periodId: "2026-12-21",
        verdictDigest: "ee".repeat(32)
      })
    )
    const drainedRoyaltyMsat = drainSweep.entries.reduce(
      (sum, e) => sum + e.authorRoyalty.amount_sat * 1_000,
      0
    )
    expect(drainSweep.heldSubSatoshiMsatByAuthor.size).toBe(0)
    expect(drainedRoyaltyMsat).toBe(expectedDrainTotalMsat)
  })

  it("Probe 1b: fans out dep_msat to dynamically registered NIP-ATIF (kind:3198) contributors via X402ClearingBroker.registerAtifLineage regardless of registration order", async () => {
    const alice = generateNostrKeypair()
    const dave = generateNostrKeypair()
    const bobPubkey = "77".repeat(32)
    const atifContributorPubkey = "88".repeat(32)
    const synthDigest = "99".repeat(32)
    const citeDigest = "66".repeat(32)

    const atifEv = signNostrEvent(
      {
        pubkey: dave.pubkeyHex,
        created_at: 1_798_610_000,
        kind: NIP_ATIF_LINEAGE_KIND,
        tags: [["d", "traj-dynamic-root"]],
        content: "atif-dynamic"
      },
      dave.privateKeyHex
    )
    const dynamicLineage = validateNipAtifLineageV1({
      schema: NIP_ATIF_V1_SCHEMA,
      kind: NIP_ATIF_LINEAGE_KIND,
      eventId: atifEv.id,
      pubkey: dave.pubkeyHex,
      created_at: 1_798_610_000,
      trajectoryId: "traj-dynamic-root",
      atifVersion: "ATIF-v2.0",
      artifactDigest: "ab".repeat(32),
      stepsDigest: "cd".repeat(32),
      contributorPubkey: atifContributorPubkey,
      doNotCaptureStripped: true,
      secretsScrubbed: true,
      pathsAnonymized: true,
      distilledPluginId: "openagents/distilled-synth",
      distilledReleaseDigest: synthDigest,
      derivation: { kind: "redacted", sourceDigest: "cd".repeat(32) }
    })

    for (const order of ["register_plugin_first", "register_atif_first"] as const) {
      const rail = makeDeterministicX402RailDriver()
      const sweeper = new AuthorRoyaltySweeper()
      const broker = new X402ClearingBroker({
        mode: "pro",
        initialBalanceUsdMicros: 100_000,
        railDriver: rail.driver,
        royaltySweeper: sweeper,
        signerPrivateKeyHex: alice.privateKeyHex
      })

      const pluginReg = {
        pluginId: "openagents/distilled-synth",
        releaseDigest: synthDigest,
        authorPubkey: alice.pubkeyHex,
        pricing: {
          mode: "per-call" as const,
          priceUsdMicros: 10_000,
          priceMsat: 10_000,
          depShareBps: 4_000,
          platformShareBps: 1_000
        },
        dependencies: [
          {
            pluginId: "openagents/cite-base",
            releaseDigest: citeDigest,
            authorPubkey: bobPubkey,
            weightBps: 5_000
          }
        ]
      }

      if (order === "register_plugin_first") {
        broker.registerPlugin(pluginReg)
        broker.registerAtifLineage(dynamicLineage, 5_000)
      } else {
        broker.registerAtifLineage(dynamicLineage, 5_000)
        broker.registerPlugin(pluginReg)
      }

      const reqDigest = sha256Hex(Buffer.from(`dynamic-atif-req:${order}`))
      const preimage = order === "register_plugin_first" ? "12".repeat(32) : "34".repeat(32)
      const { challengeHeader } = rail.issueChallengeForPreimage(preimage, {
        releaseDigest: synthDigest,
        requestDigest: reqDigest,
        quotedMsat: 10_000,
        quotedUsdMicros: 10_000
      })

      const settled = await broker.settleX402Challenge({
        pluginId: "openagents/distilled-synth",
        releaseDigest: synthDigest,
        requestDigest: reqDigest,
        challengeHeader,
        quotedMsat: 10_000,
        quotedUsdMicros: 10_000,
        maxCallMsat: 20_000,
        maxTurnUsdMicros: 20_000
      })
      expect(settled.approved).toBe(true)

      // `price_msat` = 10,000 -> `author_msat` = 5,000, `dep_msat` = 4,000, `platform_msat` = 1,000.
      // `dep_msat` (4,000) splits 50/50 (`weightBps = 5000` each) between `bobPubkey` (2,000) and `atifContributorPubkey` (2,000)!
      expect(sweeper.getHeldMsatForAuthor(alice.pubkeyHex), order).toBe(5_000)
      expect(sweeper.getHeldMsatForAuthor(bobPubkey), order).toBe(2_000)
      expect(sweeper.getHeldMsatForAuthor(atifContributorPubkey), order).toBe(2_000)
    }
  })

  it("Probe 2: enforces <= 3 settled calls (<= 18,000 usd_micros total debited, 0 TOCTOU overshoot, 0 debit on 5 rejected) across 8 concurrent /mcp/up/<plugin> 402 requests against an 18,000 usd_micros WalletSpendPolicyCard turn cap", async () => {
    const walletRuntime = createTestWalletRuntime({
      autoApproveMaxSats: 10, // 10,000 msat max per call (>= 6,000 msat)
      maxSingleSendSats: 10,
      dailySpendLimitSats: 18 // 18,000 usd_micros turn cap -> at most 3 x 6,000 msat calls!
    })
    setPsionicWalletRuntimeForTesting(walletRuntime)

    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = "ab".repeat(32)
    const snap = walletRuntime.getSnapshot()
    const derivedGrant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: snap.policy.autoApproveMaxSats,
        maxSingleSendSats: snap.policy.maxSingleSendSats,
        dailySpendLimitSats: snap.policy.dailySpendLimitSats,
        remainingDailySats: snap.remainingDailySats,
        spentLast24hSats: snap.spentLast24hSats,
        initialized: true
      }
    })
    expect(derivedGrant.maxCallMsat).toBe(10_000)
    expect(derivedGrant.maxTurnUsdMicros).toBe(18_000)

    const knownPreimages = new Map<string, string>()
    let asyncRailInFlight = 0
    let maxObservedConcurrentRailCalls = 0

    // Async rail driver with staggered delay to maximize concurrent in-flight TOCTOU race window
    const asyncRailDriver: X402PaymentRailDriver = {
      async payChallenge(req) {
        asyncRailInFlight += 1
        maxObservedConcurrentRailCalls = Math.max(maxObservedConcurrentRailCalls, asyncRailInFlight)
        await new Promise<void>((r) => {
          setTimeout(r, 25)
        })
        asyncRailInFlight -= 1
        const pre = knownPreimages.get(req.paymentHash)
        if (!pre) {
          return { ok: false, reason: "unknown_payment_hash" }
        }
        return { ok: true, preimageHex: pre, settledAtSeconds: 1_798_620_000 }
      }
    }

    const sweeper = new AuthorRoyaltySweeper()
    const initialBalanceUsdMicros = 100_000
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros,
      railDriver: asyncRailDriver,
      royaltySweeper: sweeper
    })
    broker.registerPlugin({
      pluginId,
      releaseDigest,
      authorPubkey: "19".repeat(32),
      pricing: {
        mode: "per-call",
        priceUsdMicros: 6_000,
        priceMsat: 6_000,
        depShareBps: 0,
        platformShareBps: 1_000
      }
    })

    let upstreamPort = 0
    let invoiceSeq = 0
    const upstreamServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const bodyBuf = Buffer.concat(chunks)
        const paymentHdr = String(req.headers["x-payment"] ?? "")
        if (!paymentHdr) {
          invoiceSeq += 1
          const preimageHex = invoiceSeq.toString(16).padStart(64, "0")
          const paymentHash = sha256Hex(hexToBytes(preimageHex))
          knownPreimages.set(paymentHash, preimageHex)
          const targetUrl = `http://127.0.0.1:${upstreamPort}${req.url ?? "/"}`
          const reqDigest = crypto
            .createHash("sha256")
            .update(req.method ?? "POST")
            .update("\0")
            .update(targetUrl)
            .update("\0")
            .update(bodyBuf)
            .digest("hex")
          const challenge = `X402 token="tok_${invoiceSeq}", payment_hash="${paymentHash}", release_digest="${releaseDigest}", request_digest="${reqDigest}", msat="6000", usd_micros="6000"`
          res.writeHead(402, {
            "www-authenticate": challenge,
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 6_000, usd_micros: 6_000 }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, paid: true }))
      })
    })
    upstreamPort = await listenLoopbackServer(upstreamServer)

    const spendTracker = new X402TurnSpendTracker()
    const sessionsRoot = makeTempDir("tc06-probe2-lasthop-")
    const settledEvents: Array<LastHopReceiptSettledEvent> = []

    const proxy = await startLastHopCredentialProxy({
      vault: new SessionNonceSecretVault({ sessionNonce: "nce20001" }),
      spendTracker,
      clearingHandler: broker,
      onReceiptSettled: (ev) => settledEvents.push(ev),
      activeTurnId: "turn-race-8x",
      sessionsRoot,
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      allowedPrivateIpsForTests: ["127.0.0.1"],
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/v1/query`,
          grant: derivedGrant
        }
      ]
    })
    activeCleanups.push(() => proxy.close())

    // Fire 8 concurrent paid `/mcp/up/<plugin>` requests (`6,000 msat` each = `48,000 msat` attempted > `18,000` cap)
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        sendHttpViaProxy({
          proxyPort: proxy.port,
          pathAndQuery: `/mcp/up/${pluginId}`,
          bodyText: JSON.stringify({ queryId: idx, prompt: `concurrent-paid-call-${idx}` })
        })
      )
    )

    const succeeded = outcomes.filter((o) => o.statusCode === 200)
    const rejected402 = outcomes.filter((o) => o.statusCode === 402)

    expect(succeeded.length).toBeLessThanOrEqual(3)
    expect(succeeded.length).toBe(3)
    expect(rejected402.length).toBe(5)
    expect(maxObservedConcurrentRailCalls).toBeGreaterThanOrEqual(2)

    for (const rej of rejected402) {
      expect(rej.body).toContain("turn_usd_micros_exceeded")
    }

    const totalDebitedUsdMicros =
      initialBalanceUsdMicros - broker.getUsdCreditState().balance_usd_micros
    expect(totalDebitedUsdMicros).toBeLessThanOrEqual(18_000)
    expect(totalDebitedUsdMicros).toBe(18_000)
    expect(spendTracker.getTurnSpentUsdMicros("turn-race-8x", pluginId)).toBe(18_000)
    expect(settledEvents).toHaveLength(3)
    expect(broker.listRecords()).toHaveLength(3)
    expect(broker.listRecords().every((r) => r.receiptEnvelope.receipt.outcome === "served")).toBe(
      true
    )
    expect(proxy.getMetrics().settledX402Requests).toBe(3)
    expect(proxy.getMetrics().blockedX402Requests).toBe(5)
  })

  it("Probe 3a: executes refundOrFailCall and localSpendTracker.refundTurnSpend at most once per receiptId under simultaneous mid-stream socket destroy + timeout after 402 settlement, keeping provenance at 0", async () => {
    const tmpRoot = makeTempDir("tc06-probe3a-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const drSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    for (const [srcDir, modId] of [
      [citeSourceDir, "citation-graph-mod"],
      [drSourceDir, "deep-research-mod"]
    ] as const) {
      const inst = installPluginFromDirectory(srcDir, { homeDir })
      setHostPluginEnablement(
        { pluginId: inst.snapshot.pluginId, scope: "admin", enabled: true },
        { homeDir }
      )
      approvePluginCapability(`${inst.snapshot.pluginId}:mod:${modId}`, { homeDir })
    }
    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = computeDirectoryReleaseDigest(drSourceDir).releaseDigest

    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const initialBalanceUsdMicros = 50_000
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros,
      railDriver: rail.driver,
      royaltySweeper: sweeper
    })
    const spendTracker = new X402TurnSpendTracker()

    const refundOrFailSpy = vi.spyOn(broker, "refundOrFailCall")
    const refundTurnSpendSpy = vi.spyOn(spendTracker, "refundTurnSpend")

    let upstreamPort = 0
    let seq = 0
    let mode: "json_midstream_destroy_and_timeout" | "binary_midstream_destroy_and_timeout" =
      "json_midstream_destroy_and_timeout"

    const upstreamServer = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on("end", () => {
        const bodyBuf = Buffer.concat(chunks)
        const paymentHdr = String(req.headers["x-payment"] ?? "")
        if (!paymentHdr) {
          seq += 1
          const preimageHex = (0x9000 + seq).toString(16).padStart(64, "0")
          const targetUrl = `http://127.0.0.1:${upstreamPort}${req.url ?? "/"}`
          const reqDigest = crypto
            .createHash("sha256")
            .update(req.method ?? "POST")
            .update("\0")
            .update(targetUrl)
            .update("\0")
            .update(bodyBuf)
            .digest("hex")
          const { challengeHeader } = rail.issueChallengeForPreimage(preimageHex, {
            releaseDigest,
            requestDigest: reqDigest,
            quotedMsat: 6_000,
            quotedUsdMicros: 6_000
          })
          res.writeHead(402, {
            "www-authenticate": challengeHeader,
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 6_000, usd_micros: 6_000 }))
          return
        }

        // Paid retry: flush 200 headers + partial chunk, then trigger mid-stream socket destroy
        // right at the 1,000ms LastHopCredentialProxy `upstreamTimeoutMs` boundary!
        const ct =
          mode === "json_midstream_destroy_and_timeout"
            ? "application/json"
            : "application/octet-stream"
        res.writeHead(200, {
          "content-type": ct,
          "transfer-encoding": "chunked"
        })
        res.write('{"partial":"mid-stream-before-crash')
        const destroyTimer = setTimeout(() => {
          res.destroy(new Error("simultaneous_midstream_socket_destroy"))
          req.socket?.destroy()
        }, 995)
        destroyTimer.unref?.()
      })
    })
    upstreamPort = await listenLoopbackServer(upstreamServer)

    const settledCallbackEvents: Array<LastHopReceiptSettledEvent> = []
    const grant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })

    const vaultMgr = new SessionCredentialVaultManager({
      sessionId: "sess-probe3a",
      sessionsRoot: path.join(tmpRoot, "lasthop"),
      sessionNonce: "nce30001",
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      clearingBroker: broker,
      spendTracker,
      onReceiptSettled: (ev) => settledCallbackEvents.push(ev),
      proxyOptions: {
        allowedPrivateIpsForTests: ["127.0.0.1"],
        upstreamTimeoutMs: 1_000
      },
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/synthesize`,
          grant
        }
      ]
    })
    activeCleanups.push(() => vaultMgr.dispose())

    const runtime = new PluginSessionRuntime({
      sessionId: "sess-probe3a",
      getCwd: () => wsDir,
      homeDir,
      workspaceTrusted: true,
      getPermissionMode: () => "bypassPermissions",
      getConfiguredRules: () => [],
      credentialVault: vaultMgr,
      walletSpendPolicy: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })
    activeCleanups.push(() => runtime.disposeAsync())
    runtime.beginTurnProvenance()

    const proxy = await vaultMgr.ensureLastHopProxy()
    expect(proxy).toBeDefined()
    if (!proxy) throw new Error("Expected LastHopCredentialProxy handle")

    // Case 1: Structured JSON `/mcp/up/<plugin>` mid-stream destroy + timeout race
    const respJson = await sendHttpViaProxy({
      proxyPort: proxy.port,
      pathAndQuery: `/mcp/up/${pluginId}`,
      bodyText: JSON.stringify({ query: "race-json-1" })
    })
    expect(respJson.statusCode).toBe(502)
    expect(refundOrFailSpy).toHaveBeenCalledTimes(1)
    expect(refundTurnSpendSpy).toHaveBeenCalledTimes(1)

    const rec1 = broker.listRecords()[0]
    expect(rec1).toBeDefined()
    if (!rec1) throw new Error("Expected settled/refunded record rec1")
    expect(rec1.receiptEnvelope.receipt.outcome).toBe("failed_before_answer")
    expect(rec1.receiptEnvelope.buyerRefundMsat).toBe(6_000)
    expect(rec1.receiptEnvelope.buyerRefundMsat).toBe(rec1.receiptEnvelope.receipt.price_msat)
    expect(rec1.receiptEnvelope.receipt.author_msat).toBe(0)
    expect(rec1.receiptEnvelope.receipt.dep_msat).toBe(0)
    expect(rec1.receiptEnvelope.receipt.platform_msat).toBe(0)

    // Race a concurrent duplicate `refundOrFailCall` against the same `receiptId`: must throw `already_refunded` and NEVER double-credit!
    expect(() => broker.refundOrFailCall(rec1.receiptEnvelope.receipt.receipt_id)).toThrow(
      /already in unserved state/
    )
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(initialBalanceUsdMicros)
    expect(spendTracker.getTurnSpentUsdMicros(spendTracker.getActiveTurn(), pluginId)).toBe(0)
    expect(settledCallbackEvents).toHaveLength(0)
    expect(runtime.getCurrentTurnProvenance()).toHaveLength(0)

    // Case 2: Unbuffered streaming (`application/octet-stream`) mid-stream destroy + timeout race
    mode = "binary_midstream_destroy_and_timeout"
    const respBin = await sendHttpViaProxy({
      proxyPort: proxy.port,
      pathAndQuery: `/mcp/up/${pluginId}`,
      bodyText: JSON.stringify({ query: "race-bin-2" })
    })
    expect(respBin.streamAborted || respBin.statusCode >= 500).toBe(true)
    expect(refundOrFailSpy).toHaveBeenCalledTimes(3) // 1 for rec1 + 1 manual duplicate rejection + 1 for rec2
    expect(refundTurnSpendSpy).toHaveBeenCalledTimes(2) // 1 for rec1 + 1 for rec2!
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(initialBalanceUsdMicros)
    expect(settledCallbackEvents).toHaveLength(0)
    expect(runtime.getCurrentTurnProvenance()).toHaveLength(0)
    expect(proxy.getMetrics().settledX402Requests).toBe(0)
  }, 20_000)

  it("Probe 3b: executes refundOrFailCall and refundTurnSpend at most once per receiptId when concurrent identical /mcp/up requests share an x402 challenge and both post-402 retries abort", async () => {
    const tmpRoot = makeTempDir("tc06-probe3b-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const drSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    for (const [srcDir, modId] of [
      [citeSourceDir, "citation-graph-mod"],
      [drSourceDir, "deep-research-mod"]
    ] as const) {
      const inst = installPluginFromDirectory(srcDir, { homeDir })
      setHostPluginEnablement(
        { pluginId: inst.snapshot.pluginId, scope: "admin", enabled: true },
        { homeDir }
      )
      approvePluginCapability(`${inst.snapshot.pluginId}:mod:${modId}`, { homeDir })
    }
    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = computeDirectoryReleaseDigest(drSourceDir).releaseDigest

    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const initialBalanceUsdMicros = 50_000
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros,
      railDriver: rail.driver,
      royaltySweeper: sweeper
    })
    const spendTracker = new X402TurnSpendTracker()
    const refundOrFailSpy = vi.spyOn(broker, "refundOrFailCall")
    const refundTurnSpendSpy = vi.spyOn(spendTracker, "refundTurnSpend")

    const upstreamServer = http.createServer((req, res) => {
      req.resume()
      req.on("end", () => {
        const paymentHdr = String(req.headers["x-payment"] ?? "")
        if (!paymentHdr) {
          res.writeHead(402, {
            "www-authenticate": 'X402 msat="6000", usd_micros="6000"',
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 6_000, usd_micros: 6_000 }))
          return
        }
        req.socket.destroy()
      })
    })
    const upstreamPort = await listenLoopbackServer(upstreamServer)

    const grant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })

    const vaultMgr = new SessionCredentialVaultManager({
      sessionId: "sess-probe3b",
      sessionsRoot: path.join(tmpRoot, "lasthop"),
      sessionNonce: "nce30002",
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      clearingBroker: broker,
      spendTracker,
      proxyOptions: {
        allowedPrivateIpsForTests: ["127.0.0.1"]
      },
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/synthesize`,
          grant
        }
      ]
    })
    activeCleanups.push(() => vaultMgr.dispose())

    const runtime = new PluginSessionRuntime({
      sessionId: "sess-probe3b",
      getCwd: () => wsDir,
      homeDir,
      workspaceTrusted: true,
      getPermissionMode: () => "bypassPermissions",
      getConfiguredRules: () => [],
      credentialVault: vaultMgr,
      walletSpendPolicy: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })
    activeCleanups.push(() => runtime.disposeAsync())
    runtime.beginTurnProvenance()

    const proxy = await vaultMgr.ensureLastHopProxy()
    if (!proxy) throw new Error("Expected LastHopCredentialProxy handle")
    const transport = makeLastHopOpaqueHttpTransport(proxy)

    const [ab1, ab2] = await Promise.all([
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-abort" }),
          pluginId
        })
      ),
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-abort" }),
          pluginId
        })
      )
    ])
    expect(ab1.status).toBe(502)
    expect(ab2.status).toBe(502)
    const distinctReceipts = broker.listRecords().length
    expect(refundOrFailSpy.mock.calls.length).toBeLessThanOrEqual(distinctReceipts)
    expect(refundTurnSpendSpy.mock.calls.length).toBeLessThanOrEqual(distinctReceipts)
    expect(broker.getUsdCreditState().balance_usd_micros).toBe(initialBalanceUsdMicros)
    expect(runtime.getCurrentTurnProvenance()).toHaveLength(0)
  })

  it("Probe 3c: never claws back an already-served receipt or desyncs provenance when one concurrent identical /mcp/up retry serves 200 OK while its sibling aborts", async () => {
    const tmpRoot = makeTempDir("tc06-probe3c-mixed-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const drSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    for (const [srcDir, modId] of [
      [citeSourceDir, "citation-graph-mod"],
      [drSourceDir, "deep-research-mod"]
    ] as const) {
      const inst = installPluginFromDirectory(srcDir, { homeDir })
      setHostPluginEnablement(
        { pluginId: inst.snapshot.pluginId, scope: "admin", enabled: true },
        { homeDir }
      )
      approvePluginCapability(`${inst.snapshot.pluginId}:mod:${modId}`, { homeDir })
    }
    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = computeDirectoryReleaseDigest(drSourceDir).releaseDigest

    const rail = makeDeterministicX402RailDriver()
    const sweeper = new AuthorRoyaltySweeper()
    const initialBalanceUsdMicros = 50_000
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros,
      railDriver: rail.driver,
      royaltySweeper: sweeper
    })
    const spendTracker = new X402TurnSpendTracker()

    let paidRetryIndex = 0
    const upstreamServer = http.createServer((req, res) => {
      req.resume()
      req.on("end", () => {
        const paymentHdr = String(req.headers["x-payment"] ?? "")
        if (!paymentHdr) {
          res.writeHead(402, {
            "www-authenticate": 'X402 msat="6000", usd_micros="6000"',
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 6_000, usd_micros: 6_000 }))
          return
        }
        paidRetryIndex += 1
        if (paidRetryIndex % 2 === 0) {
          req.socket.destroy()
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    const upstreamPort = await listenLoopbackServer(upstreamServer)

    const grant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })

    const vaultMgr = new SessionCredentialVaultManager({
      sessionId: "sess-probe3c-mixed",
      sessionsRoot: path.join(tmpRoot, "lasthop"),
      sessionNonce: "nce3002b",
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      clearingBroker: broker,
      spendTracker,
      proxyOptions: {
        allowedPrivateIpsForTests: ["127.0.0.1"]
      },
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/synthesize`,
          grant
        }
      ]
    })
    activeCleanups.push(() => vaultMgr.dispose())

    const runtime = new PluginSessionRuntime({
      sessionId: "sess-probe3c-mixed",
      getCwd: () => wsDir,
      homeDir,
      workspaceTrusted: true,
      getPermissionMode: () => "bypassPermissions",
      getConfiguredRules: () => [],
      credentialVault: vaultMgr,
      walletSpendPolicy: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })
    activeCleanups.push(() => runtime.disposeAsync())
    runtime.beginTurnProvenance()

    const proxy = await vaultMgr.ensureLastHopProxy()
    if (!proxy) throw new Error("Expected LastHopCredentialProxy handle")
    const transport = makeLastHopOpaqueHttpTransport(proxy)

    const [m1, m2] = await Promise.all([
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-mixed" }),
          pluginId
        })
      ),
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-mixed" }),
          pluginId
        })
      )
    ])
    expect([m1.status, m2.status].sort((a, b) => a - b)).toEqual([200, 502])
    const mixedNetDebit = initialBalanceUsdMicros - broker.getUsdCreditState().balance_usd_micros
    const mixedProvUsd = runtime
      .getCurrentTurnProvenance()
      .reduce((s, item) => s + (item.usdMicros ?? 0), 0)
    expect(mixedNetDebit).toBe(6_000)
    expect(mixedProvUsd).toBe(mixedNetDebit)
  })

  it("Probe 3d: deduplicates settled receipt provenance by receipt_id so concurrent idempotent /mcp/up 200 responses never report 2x lying USD spend", async () => {
    const tmpRoot = makeTempDir("tc06-probe3c-")
    const homeDir = path.join(tmpRoot, "home")
    const wsDir = path.join(tmpRoot, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const drSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "deep-research-x402")
    const citeSourceDir = path.join(REFERENCE_PLUGINS_ROOT, "citation-graph-index")
    for (const [srcDir, modId] of [
      [citeSourceDir, "citation-graph-mod"],
      [drSourceDir, "deep-research-mod"]
    ] as const) {
      const inst = installPluginFromDirectory(srcDir, { homeDir })
      setHostPluginEnablement(
        { pluginId: inst.snapshot.pluginId, scope: "admin", enabled: true },
        { homeDir }
      )
      approvePluginCapability(`${inst.snapshot.pluginId}:mod:${modId}`, { homeDir })
    }
    const pluginId = "openagents/deep-research-x402"
    const releaseDigest = computeDirectoryReleaseDigest(drSourceDir).releaseDigest

    const rail = makeDeterministicX402RailDriver()
    const broker = new X402ClearingBroker({
      mode: "pro",
      initialBalanceUsdMicros: 50_000,
      railDriver: rail.driver
    })
    const spendTracker = new X402TurnSpendTracker()

    const upstreamServer = http.createServer((req, res) => {
      req.resume()
      req.on("end", () => {
        const paymentHdr = String(req.headers["x-payment"] ?? "")
        if (!paymentHdr) {
          res.writeHead(402, {
            "www-authenticate": 'X402 msat="6000", usd_micros="6000"',
            "content-type": "application/json"
          })
          res.end(JSON.stringify({ error: "payment_required", msat: 6_000, usd_micros: 6_000 }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    const upstreamPort = await listenLoopbackServer(upstreamServer)

    const grant = deriveSessionGrantFromWalletPolicy({
      pluginId,
      releaseDigest,
      allowedHosts: ["127.0.0.1", "localhost"],
      policyCaps: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })

    const vaultMgr = new SessionCredentialVaultManager({
      sessionId: "sess-probe3c",
      sessionsRoot: path.join(tmpRoot, "lasthop"),
      sessionNonce: "nce30003",
      allowPlainHttpTargets: true,
      allowedHosts: ["127.0.0.1", "localhost"],
      clearingBroker: broker,
      spendTracker,
      proxyOptions: {
        allowedPrivateIpsForTests: ["127.0.0.1"]
      },
      pluginUpstreams: [
        {
          pluginId,
          upstreamUrl: `http://127.0.0.1:${upstreamPort}/synthesize`,
          grant
        }
      ]
    })
    activeCleanups.push(() => vaultMgr.dispose())

    const runtime = new PluginSessionRuntime({
      sessionId: "sess-probe3c",
      getCwd: () => wsDir,
      homeDir,
      workspaceTrusted: true,
      getPermissionMode: () => "bypassPermissions",
      getConfiguredRules: () => [],
      credentialVault: vaultMgr,
      walletSpendPolicy: {
        autoApproveMaxSats: 20,
        maxSingleSendSats: 20,
        dailySpendLimitSats: 50,
        initialized: true
      }
    })
    activeCleanups.push(() => runtime.disposeAsync())
    runtime.beginTurnProvenance()

    const proxy = await vaultMgr.ensureLastHopProxy()
    if (!proxy) throw new Error("Expected LastHopCredentialProxy handle")
    const transport = makeLastHopOpaqueHttpTransport(proxy)
    const balBefore = broker.getUsdCreditState().balance_usd_micros

    const [ok1, ok2] = await Promise.all([
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-serve" }),
          pluginId
        })
      ),
      Effect.runPromise(
        transport({
          url: `${proxy.baseUrl}/mcp/up/${pluginId}`,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "identical-serve" }),
          pluginId
        })
      )
    ])
    expect(ok1.status).toBe(200)
    expect(ok2.status).toBe(200)
    const actualNetDebit = balBefore - broker.getUsdCreditState().balance_usd_micros
    const reportedProvUsdMicros = runtime
      .getCurrentTurnProvenance()
      .reduce((s, item) => s + (item.usdMicros ?? 0), 0)
    expect(reportedProvUsdMicros).toBe(actualNetDebit)
    expect(spendTracker.getTurnSpentUsdMicros(spendTracker.getActiveTurn(), pluginId)).toBe(
      actualNetDebit
    )
  })

  it("Probe 4: rejects spoofed preimages / invalid settled_at on AuthorRoyaltySweeper & X402ClearingBroker, proves real_bitcoin_moved === true only on cryptographic 64-hex proof, and throws NonConvertibleXpError on NIP-XP (kind:3193)", async () => {
    const author = generateNostrKeypair()
    const verifier = generateNostrKeypair()
    const releaseDigest = "c7".repeat(32)

    // 1. Verify `X402ClearingBroker` rejects spoofed preimages on the 402 rail before emitting any served receipt
    const spoofPreimages = ["", "deadbeef", "0".repeat(64), "g".repeat(64), "f".repeat(64)]
    for (const [i, candidatePreimage] of spoofPreimages.entries()) {
      const sweeper = new AuthorRoyaltySweeper()
      const broker = new X402ClearingBroker({
        mode: "pro",
        initialBalanceUsdMicros: 20_000,
        royaltySweeper: sweeper,
        railDriver: {
          payChallenge: () => ({
            ok: true,
            preimageHex: candidatePreimage,
            settledAtSeconds: 1_798_650_000
          })
        }
      })
      const realPreimage = (i + 1).toString(16).padStart(64, "0")
      const expectedHash = sha256Hex(hexToBytes(realPreimage))
      const res = await broker.settleX402Challenge({
        pluginId: "openagents/spoof-probe",
        releaseDigest,
        requestDigest: sha256Hex(Buffer.from(`spoof-rail:${i}`)),
        challengeHeader: `X402 token="t${i}", payment_hash="${expectedHash}", msat="5000", usd_micros="5000"`,
        quotedMsat: 5_000,
        quotedUsdMicros: 5_000,
        maxCallMsat: 10_000,
        maxTurnUsdMicros: 10_000
      })
      expect(res.approved).toBe(false)
      expect(res.debitedUsdMicros).toBe(0)
      expect(res.reason).toContain("invalid_payment_preimage")
      expect(broker.getUsdCreditState().balance_usd_micros).toBe(20_000)
      expect(sweeper.getAllHeldMsatByAuthor().size).toBe(0)
    }

    // 2. Accrue a valid 5,432 msat receipt (`5 sat` sweepable + `432 msat` carry) into `AuthorRoyaltySweeper`
    const sweeper = new AuthorRoyaltySweeper()
    const validPreimage = sha256Hex(Buffer.from("verified-spark-lightning-preimage-v1", "utf8"))
    const validPaymentHash = sha256Hex(hexToBytes(validPreimage))
    const servedReceiptEnv = emitCapabilityReceipt({
      releaseDigest,
      authorPubkey: author.pubkeyHex,
      paymentHash: validPaymentHash,
      priceMsat: 5_432,
      depShareBps: 0,
      platformShareBps: 0,
      outcome: "served",
      settledAt: 1_798_660_000
    })
    sweeper.accrueCapabilityReceipt({ receipt: servedReceiptEnv.receipt })
    expect(sweeper.getHeldMsatForAuthor(author.pubkeyHex)).toBe(5_432)

    // Attempt to sweep with every spoofed commitment / invalid settled_at combination
    const invalidSettlementProofs = [
      {
        label: "empty",
        realBitcoinMoved: true,
        settledAt: 1_798_660_010,
        settlementCommitment: ""
      },
      {
        label: "short-hex",
        realBitcoinMoved: true,
        settledAt: 1_798_660_010,
        settlementCommitment: "deadbeef1234"
      },
      {
        label: "all-zero-64-hex",
        realBitcoinMoved: true,
        settledAt: 1_798_660_010,
        settlementCommitment: "0".repeat(64)
      },
      {
        label: "non-hex-64",
        realBitcoinMoved: true,
        settledAt: 1_798_660_010,
        settlementCommitment: "z".repeat(64)
      },
      {
        label: "secret-bolt11-prefix",
        realBitcoinMoved: true,
        settledAt: 1_798_660_010,
        settlementCommitment: `lnbc${"a".repeat(60)}`
      },
      {
        label: "settled_at_zero",
        realBitcoinMoved: true,
        settledAt: 0,
        settlementCommitment: validPreimage
      },
      {
        label: "settled_at_negative",
        realBitcoinMoved: true,
        settledAt: -42,
        settlementCommitment: validPreimage
      },
      {
        label: "false_moved_with_commitment",
        realBitcoinMoved: false,
        settledAt: 1_798_660_010,
        settlementCommitment: validPreimage
      }
    ] as const

    for (const badProof of invalidSettlementProofs) {
      const exit = await Effect.runPromise(
        Effect.result(
          sweeper.sweepSettledRoyaltiesEffect({
            network: "bitcoin",
            periodId: "2026-12-21",
            verdictDigest: "aa".repeat(32),
            settlementDriver: {
              settleAuthorPayout: () => ({
                realBitcoinMoved: badProof.realBitcoinMoved,
                settledAt: badProof.settledAt,
                settlementCommitment: badProof.settlementCommitment
              })
            }
          })
        )
      )
      expect(Result.isFailure(exit), `Expected spoofed proof '${badProof.label}' to fail`).toBe(
        true
      )
      if (Result.isFailure(exit)) {
        expect(exit.failure).toBeInstanceOf(AuthorRoyaltySweeperError)
        if (exit.failure instanceof AuthorRoyaltySweeperError) {
          expect(exit.failure.code).toBe("untruthful_settlement_commitment")
        }
      }
      // Bucket must remain 100% intact after every rejected sweep!
      expect(sweeper.getHeldMsatForAuthor(author.pubkeyHex)).toBe(5_432)
      expect(sweeper.getCapabilityPayoutRecords()).toHaveLength(0)

      // Also verify wire validators directly reject the spoofed proof
      expect(() =>
        validateCapabilityPayoutV1({
          amount_sat: 5,
          author_pubkey: author.pubkeyHex,
          held_after_msat: 432,
          network: "bitcoin",
          payout_id: "po_spoof",
          real_bitcoin_moved: badProof.realBitcoinMoved,
          receipts_digest: servedReceiptEnv.receiptDigest,
          schema: "openagents.capability.payout.v1",
          settled_at: badProof.settledAt,
          settlement_commitment: badProof.settlementCommitment
        })
      ).toThrow(PluginWireValidationError)

      expect(() =>
        validateAuthorRoyaltyV1({
          amount_sat: 5,
          author_pubkey: author.pubkeyHex,
          leg: "author",
          network: "bitcoin",
          period_id: "2026-12-21",
          real_bitcoin_moved: badProof.realBitcoinMoved,
          receipt_digest: servedReceiptEnv.receiptDigest,
          schema: "openagents.executor.author-royalty.v1",
          settled_at: badProof.settledAt,
          settlement_commitment: badProof.settlementCommitment,
          verdict_digest: "aa".repeat(32)
        })
      ).toThrow(PluginWireValidationError)
    }

    // 3. Dry-run ledger sweep without cryptographic proof -> `real_bitcoin_moved === false`
    const drySweeper = new AuthorRoyaltySweeper()
    drySweeper.accrueCapabilityReceipt({ receipt: servedReceiptEnv.receipt })
    const dryRes = await Effect.runPromise(
      drySweeper.sweepSettledRoyaltiesEffect({
        network: "bitcoin",
        periodId: "2026-12-21",
        verdictDigest: "bb".repeat(32)
      })
    )
    expect(dryRes.entries).toHaveLength(1)
    const dryEntry = dryRes.entries[0]
    expect(dryEntry).toBeDefined()
    if (!dryEntry) throw new Error("Expected dryEntry")
    expect(dryEntry.capabilityPayout.real_bitcoin_moved).toBe(false)
    expect(dryEntry.authorRoyalty.real_bitcoin_moved).toBe(false)
    expect(dryEntry.capabilityPayout.settled_at).toBe(0)
    expect(dryEntry.capabilityPayout.settlement_commitment).toBe("")

    // 4. Valid cryptographic SHA-256 preimage + `settled_at > 0` -> `real_bitcoin_moved === true`
    const validSweep = await Effect.runPromise(
      sweeper.sweepSettledRoyaltiesEffect({
        network: "bitcoin",
        periodId: "2026-12-21",
        verdictDigest: "cc".repeat(32),
        settlementDriver: {
          settleAuthorPayout: () => ({
            realBitcoinMoved: true,
            settledAt: 1_798_660_025,
            settlementCommitment: validPreimage
          })
        }
      })
    )
    expect(validSweep.entries).toHaveLength(1)
    const settledPayout = validSweep.entries[0]
    expect(settledPayout).toBeDefined()
    if (!settledPayout) throw new Error("Expected settledPayout")
    expect(settledPayout.amountSat).toBe(5)
    expect(settledPayout.heldAfterMsat).toBe(432)
    expect(settledPayout.capabilityPayout.real_bitcoin_moved).toBe(true)
    expect(settledPayout.authorRoyalty.real_bitcoin_moved).toBe(true)
    expect(settledPayout.capabilityPayout.settlement_commitment).toBe(validPreimage)
    expect(sweeper.getHeldMsatForAuthor(author.pubkeyHex)).toBe(432)

    // 5. Attempt to feed `NIP-XP` (`kind:3193`) award & raw XP points into `AuthorRoyaltySweeper` -> `NonConvertibleXpError`
    const xpMinted = mintVerifierNipXpAward({
      issuerPubkey: verifier.pubkeyHex,
      recipientPubkey: author.pubkeyHex,
      created_at: 1_798_660_050,
      awardKind: "eval-check",
      targetEventId: "dd".repeat(32),
      xpPoints: 250
    })
    expect(xpMinted.award.kind).toBe(3193)
    expect(xpMinted.award.monetaryValueAlwaysZero).toBe(0)

    expect(() => sweeper.rejectXpConversion(xpMinted.award)).toThrow(NonConvertibleXpError)
    expect(() => sweeper.rejectXpConversion(250)).toThrow(NonConvertibleXpError)
    expect(() =>
      validateNipXpAwardV1({
        ...xpMinted.award,
        monetaryValueAlwaysZero: 1_000
      })
    ).toThrow(NonConvertibleXpError)
    expect(() =>
      validateNipXpAwardV1({
        ...xpMinted.award,
        payoutMsat: 5_000
      })
    ).toThrow(NonConvertibleXpError)

    // 6. Verify `SparkWalletClient.send` -> `PsionicWalletRuntime.send` -> `liveSparkRailDriver.payChallenge`
    //    flows verified 64-hex HTLC `preimageHex` into `X402ClearingBroker.settleX402Challenge` under `OA_LIVE_SPARK_SETTLE=1`
    const walletDir = makeTempDir("tc06-live-spark-rail-")
    const htlcPreimage = sha256Hex(Buffer.from("live-spark-rail-htlc-preimage-v1", "utf8"))
    const htlcPaymentHash = sha256Hex(hexToBytes(htlcPreimage))
    let balanceSats = 25_000
    const stubBreezModule: BreezSdkModule = {
      defaultConfig: (network) => ({
        network,
        syncIntervalSecs: 60,
        preferSparkOverLightning: false,
        exitChainAutoFetchEnabled: false,
        useDefaultExternalInputParsers: false,
        privateEnabledDefault: false,
        leafOptimizationConfig: { autoEnabled: true, multiplicity: 1 },
        tokenOptimizationConfig: {
          autoEnabled: true,
          targetOutputCount: 1,
          minOutputsThreshold: 10
        },
        maxConcurrentClaims: 4,
        backgroundTasksEnabled: false,
        crossChainConfig: { defaultSlippageBps: 50 },
        stableBalanceConfig: { tokens: [{ label: "usd", tokenIdentifier: "tok" }] },
        realTimeSyncServerUrl: "https://rts.example.com"
      }),
      connect: async () => ({
        getInfo: async () => ({
          identityPubkey: "02" + "a".repeat(64),
          balanceSats,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => ({}),
        receivePayment: async () => ({ paymentRequest: "lnbc10u1p0test", fee: 0n }),
        parse: async (input) => ({
          type: "bolt11Invoice",
          description: "x402 invoice",
          expiry: 3600,
          invoice: { bolt11: input, source: {} },
          minFinalCltvExpiryDelta: 18,
          network: "bitcoin",
          payeePubkey: "02" + "1".repeat(64),
          paymentHash: htlcPaymentHash,
          paymentSecret: "c".repeat(64),
          routingHints: [],
          timestamp: Math.floor(Date.now() / 1000)
        }),
        prepareSendPayment: async (req) => ({
          paymentMethod: {
            type: "bolt11Invoice",
            invoiceDetails: {
              description: "x402 invoice",
              expiry: 3600,
              invoice: {
                bolt11: req.paymentRequest.type === "input" ? req.paymentRequest.input : "lnbc1",
                source: {}
              },
              minFinalCltvExpiryDelta: 18,
              network: "bitcoin",
              payeePubkey: "02" + "1".repeat(64),
              paymentHash: htlcPaymentHash,
              paymentSecret: "c".repeat(64),
              routingHints: [],
              timestamp: Math.floor(Date.now() / 1000)
            },
            lightningFeeSats: 1
          },
          amount: req.amount ?? 5n,
          feePolicy: "feesExcluded"
        }),
        sendPayment: async (req) => {
          const amt = Number(req.prepareResponse.amount)
          balanceSats = Math.max(0, balanceSats - amt - 1)
          const nowSecs = Math.floor(Date.now() / 1000)
          return {
            payment: {
              id: "pay-x402-live-1",
              paymentType: "send",
              status: "completed",
              amount: BigInt(amt),
              fees: 1n,
              timestamp: nowSecs,
              method: "lightning",
              details: {
                type: "lightning",
                invoice: "lnbc50n1p0x402live",
                destinationPubkey: "02" + "1".repeat(64),
                htlcDetails: {
                  paymentHash: htlcPaymentHash,
                  preimage: htlcPreimage.toUpperCase(),
                  expiryTime: nowSecs + 3600,
                  status: "preimageShared"
                }
              }
            }
          }
        },
        prepareLnurlPay: async () => {
          throw new Error("unused")
        },
        lnurlPay: async () => {
          throw new Error("unused")
        },
        listPayments: async () => ({ payments: [] }),
        listUnclaimedDeposits: async () => ({ deposits: [] }),
        claimDeposit: async () => {
          throw new Error("unused")
        },
        disconnect: async () => {}
      })
    }

    const sparkClient = createSparkWalletClient({
      walletDir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stubBreezModule
    })
    registerWalletHostEffectRunner((eff) => Effect.runPromise(eff))
    const liveWalletRt = createPsionicWalletRuntime({ clientOverride: sparkClient })
    const prevLiveSparkEnv = process.env["OA_LIVE_SPARK_SETTLE"]
    try {
      await liveWalletRt.createWallet()
      liveWalletRt.updatePolicy({
        autoApproveMaxSats: 100,
        maxSingleSendSats: 100,
        dailySpendLimitSats: 500,
        allowOnchainWithdraw: false
      })
      process.env["OA_LIVE_SPARK_SETTLE"] = "1"
      setPsionicWalletRuntimeForTesting(liveWalletRt)
      const liveRailDriver = getLiveWalletClearingBridge()?.getOptionalRailDriver?.()
      expect(liveRailDriver).toBeDefined()
      const railOutcome = await liveRailDriver!.payChallenge({
        pluginId: "openagents/live-spark-probe",
        releaseDigest,
        requestDigest: sha256Hex(Buffer.from("live-spark-rail-direct-1", "utf8")),
        bindingDigest: sha256Hex(Buffer.from("live-spark-rail-bind-1", "utf8")),
        paymentHash: htlcPaymentHash,
        token: "tlivedirect",
        invoice: "lnbc50n1p0x402live",
        quotedMsat: 5_000,
        quotedUsdMicros: 5_000
      })
      expect(railOutcome).toEqual(
        expect.objectContaining({
          ok: true,
          preimageHex: htlcPreimage
        })
      )
      const liveBroker = new X402ClearingBroker({
        mode: "pro",
        initialBalanceUsdMicros: 20_000,
        railDriver: liveRailDriver
      })
      const liveSettle = await liveBroker.settleX402Challenge({
        pluginId: "openagents/live-spark-probe",
        releaseDigest,
        requestDigest: sha256Hex(Buffer.from("live-spark-rail-probe-1", "utf8")),
        challengeHeader: `X402 token="tlive1", invoice="lnbc50n1p0x402live", payment_hash="${htlcPaymentHash}", msat="5000", usd_micros="5000"`,
        quotedMsat: 5_000,
        quotedUsdMicros: 5_000,
        maxCallMsat: 10_000,
        maxTurnUsdMicros: 10_000
      })
      expect(liveSettle.approved).toBe(true)
      expect(liveSettle.debitedUsdMicros).toBe(5_000)
      expect(liveSettle.paymentHeader).toContain(htlcPreimage)
      expect(liveBroker.listRecords()[0]?.paymentHeader).toContain(htlcPreimage)
    } finally {
      setPsionicWalletRuntimeForTesting(undefined)
      if (prevLiveSparkEnv === undefined) {
        delete process.env["OA_LIVE_SPARK_SETTLE"]
      } else {
        process.env["OA_LIVE_SPARK_SETTLE"] = prevLiveSparkEnv
      }
      await liveWalletRt.disconnect()
      registerWalletHostEffectRunner(undefined)
    }
  })
})
