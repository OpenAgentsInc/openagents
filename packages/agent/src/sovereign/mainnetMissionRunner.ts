import fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { pathExistsAsync, writeAtomicFile0600 } from "./asyncRuntime.ts"
import { decodeGroupCredential, decodeShareCredential, encodeNpub } from "./credentials.ts"
import { DavePolicyLedger, DaveSovereignBrokerDaemon } from "./daveTraceBroker.ts"
import {
  backfillCanonicalEventsToPool,
  CURATED_INDEPENDENT_RELAYS,
  MultiRelayPool,
  OPENAGENTS_PEER_RELAY,
  probeRelayHealth,
  type Nip65RelayEntry,
  type RelayHealthProbeResult
} from "./multiRelayPool.ts"
import { NostrRelayClient } from "./nostrRelayClient.ts"
import {
  PolicyTreasurySigner,
  SOV_KIND_PROFILE,
  SOV_KIND_SCHEDULE,
  SOV_KIND_SPARK_DELIVERY,
  SOV_KIND_STATE,
  SOV_KIND_TRAJECTORY,
  SOV_KIND_TREASURY,
  type SovereignTreasuryPolicyConfig
} from "./policyTreasurySigner.ts"
import {
  connectRealSparkSettlementRail,
  type SovereignSettlementRail
} from "./realSparkRail.ts"
import {
  rotateSovereignAgentKeyShares,
  runStatelessSovereignTick,
  type DeployedSovereignAgentBundle,
  type SovereignAgentProfilePayload,
  type StatelessTickResult
} from "./sovereignAgent.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"
import {
  publishSovereignDiscoverySuite,
  spawnSovereignAgent,
  type PublishedDiscoverySuite
} from "./sovereignDiscoveryAndSpawning.ts"
import { sendPeerSparkPayment } from "./thresholdSparkVault.ts"
import { makeOpenAgentsCloudBackend } from "./sovereignCloudBackend.ts"
import { X402ComputeBroker } from "./x402ComputeBroker.ts"

interface RecoveryAgentSlot {
  readonly npub: string
  readonly sparkAddress: string
  readonly mnemonic: string
  readonly groupCredential: string
  readonly runnerShareCredential?: string | undefined
  readonly policyShareCredential: string
  readonly guardianShareCredential: string
  readonly sparkSeedVaultEventId?: string | undefined
}

interface ExtendedMainnetRecoveryRecord {
  readonly createdAtIso: string
  readonly relayUrl: string
  readonly relayPoolUrls?: ReadonlyArray<string> | undefined
  readonly alice: RecoveryAgentSlot
  readonly bob: RecoveryAgentSlot
  readonly carol: RecoveryAgentSlot
  readonly dave?: RecoveryAgentSlot | undefined
  readonly dvm: {
    readonly dvmPubkeyHex: string
    readonly sparkAddress: string
    readonly mnemonic: string
  }
}

async function writeAtomicRecovery600(
  filePath: string,
  rec: ExtendedMainnetRecoveryRecord
): Promise<void> {
  await writeAtomicFile0600(filePath, `${JSON.stringify(rec, null, 2)}\n`)
}

async function rehydrateAgentOnPool(opts: {
  readonly label: string
  readonly pool: MultiRelayPool
  readonly fallbackLookupUrl: string
  readonly slot: RecoveryAgentSlot
  readonly settlementRail: SovereignSettlementRail
  readonly policy: SovereignTreasuryPolicyConfig
  readonly customSpendValidator?: ReturnType<DavePolicyLedger["createShare2SpendValidator"]>
  readonly core: SovereignCoreEngine
  readonly log: (line: string) => void
}): Promise<{
  readonly bundle: DeployedSovereignAgentBundle
  readonly policySigner: PolicyTreasurySigner
  readonly updatedSlot: RecoveryAgentSlot
}> {
  const group = decodeGroupCredential(opts.slot.groupCredential)
  const policyShare = decodeShareCredential(opts.slot.policyShareCredential)

  let profEvs = await opts.pool.queryEvents([
    { authors: [group.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }
  ])
  if (profEvs.length === 0) {
    const single = await NostrRelayClient.connect(opts.fallbackLookupUrl, opts.core, 8_000)
    try {
      profEvs = await single.queryEvents([
        { authors: [group.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }
      ])
    } finally {
      single.close()
    }
  }
  const latestProf = [...profEvs].sort((a, b) =>
    b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
  )[0]
  if (!latestProf) {
    throw new Error(`Missing kind:38000 Sovereign Profile for ${opts.label} (${opts.slot.npub})`)
  }
  const parsedProf = JSON.parse(latestProf.content) as SovereignAgentProfilePayload

  // Also observe highest existing state_version so anti-rollback fence starts at live head
  const stateEvs = await opts.pool.queryEvents([
    { authors: [group.agentPubkeyHex], kinds: [SOV_KIND_STATE] }
  ])
  let initialHighestVer = -1
  for (const se of stateEvs) {
    const vt = se.tags.find((t) => t[0] === "state_version")?.[1]
    const n = vt !== undefined ? Number(vt) : Number.NaN
    if (Number.isInteger(n) && n > initialHighestVer) initialHighestVer = n
  }

  const sparkAddress = await opts.settlementRail.getSparkAddress()
  const policyPool = await MultiRelayPool.connect({
    relayUrls: opts.pool.allConfiguredRelayUrls,
    core: opts.core,
    authSecretHex: policyShare.transportSecretHex,
    writeQuorum: 2
  })

  const policySigner = new PolicyTreasurySigner({
    core: opts.core,
    relay: policyPool,
    group,
    share: policyShare,
    taprootPubkeyHex: parsedProf.taprootPubkeyHex,
    taprootAddress: parsedProf.taprootAddress,
    sparkAddress,
    settlementRail: opts.settlementRail,
    initialBalanceSats: 0,
    initialHighestStateVersion: initialHighestVer,
    policy: opts.policy,
    guardianIndex: 2,
    ...(opts.customSpendValidator ? { customSpendValidator: opts.customSpendValidator } : {})
  })
  policySigner.start()
  const treasuryEv = await policySigner.syncFromSettlementRail()

  let groupCredential = opts.slot.groupCredential
  let runnerShareCredential = opts.slot.runnerShareCredential
  let policyShareCredential = opts.slot.policyShareCredential
  let guardianShareCredential = opts.slot.guardianShareCredential
  let profileEventId = latestProf.id

  if (!runnerShareCredential) {
    opts.log(`[reshare] Rotating stateless Share 1 for ${opts.label} across MultiRelayPool…`)
    const rotated = await rotateSovereignAgentKeyShares({
      relayUrl: opts.pool,
      policySigner,
      coSignerShareCredential: guardianShareCredential,
      core: opts.core
    })
    groupCredential = rotated.newGroupCredential
    runnerShareCredential = rotated.runnerShareCredential
    policyShareCredential = rotated.policyShareCredential
    guardianShareCredential = rotated.guardianShareCredential
    profileEventId = rotated.updatedProfileEventId
  }

  const updatedSlot: RecoveryAgentSlot = {
    npub: opts.slot.npub,
    sparkAddress,
    mnemonic: opts.slot.mnemonic,
    groupCredential,
    runnerShareCredential,
    policyShareCredential,
    guardianShareCredential,
    ...(opts.slot.sparkSeedVaultEventId
      ? { sparkSeedVaultEventId: opts.slot.sparkSeedVaultEventId }
      : {})
  }

  return {
    bundle: {
      keyGenerationMode: "pedersen_dkg",
      agentPubkeyHex: group.agentPubkeyHex,
      npub: encodeNpub(group.agentPubkeyHex),
      taprootPubkeyHex: parsedProf.taprootPubkeyHex,
      taprootAddress: parsedProf.taprootAddress,
      sparkAddress,
      network: "mainnet",
      groupCredential,
      runnerShareCredential,
      policyShareCredential,
      guardianShareCredential,
      profileEventId,
      stateEventId: "",
      scheduleEventId: "",
      treasuryEventId: treasuryEv.id
    },
    policySigner,
    updatedSlot
  }
}

export interface MainnetLog002MissionReceipt {
  readonly executedAtIso: string
  readonly modelId: string
  readonly relayHealthAudit: ReadonlyArray<RelayHealthProbeResult>
  readonly activeRelayPool: ReadonlyArray<string>
  readonly backfillSummary: {
    readonly sourceRelay: string
    readonly sourceCanonicalEventCount: number
    readonly replicatedCount: number
    readonly skippedForbiddenOrLegacy: number
  }
  readonly trioDiscoverySuites: Readonly<Record<"alice" | "bob" | "carol", PublishedDiscoverySuite>>
  readonly preFailoverReplication: Awaited<ReturnType<MultiRelayPool["verifyReplicationAcrossRelays"]>>
  readonly computeRecycleReceipt?: {
    readonly from: "compute_dvm"
    readonly to: "alice"
    readonly amountSats: number
    readonly feeSats: number
    readonly paymentId: string
  } | undefined
  readonly blackholeFailoverProof: {
    readonly blackholedRelay: string
    readonly survivingIndependentRelays: ReadonlyArray<string>
    readonly carolConsultationTick: StatelessTickResult
    readonly carolAuditBountyPayment: {
      readonly deliveryEventId: string
      readonly transferId: string
      readonly amountSats: number
      readonly realPaymentId?: string | undefined
    }
    readonly bobConsultationTick: StatelessTickResult
    readonly bobSpecBountyPayment: {
      readonly deliveryEventId: string
      readonly transferId: string
      readonly amountSats: number
      readonly realPaymentId?: string | undefined
    }
    readonly aliceSynthesisTick: StatelessTickResult
  }
  readonly daveGenesis: {
    readonly newlySpawned: boolean
    readonly npub: string
    readonly agentPubkeyHex: string
    readonly taprootAddress: string
    readonly sparkAddress: string
    readonly profileEventId: string
    readonly treasuryEventId: string
    readonly discovery: PublishedDiscoverySuite
    readonly sponsorPaymentReceipt?: {
      readonly deliveryEventId: string
      readonly transferId: string
      readonly amountSats: number
      readonly realPaymentId?: string | undefined
    } | undefined
    readonly replicationMatrix: Awaited<ReturnType<MultiRelayPool["verifyReplicationAcrossRelays"]>>
  }
  readonly daveTraceSaleResult?: unknown
  readonly finalBalancesSats: {
    readonly alice: number
    readonly bob: number
    readonly carol: number
    readonly dave: number
    readonly x402Compute: number
    readonly sovereignSubtotal: number
  }
}

/**
 * Executes the complete Log #002 Mainnet Mission (`#14961`–`#14965`):
 * 1. Live `NIP-11` + RTT relay health audit across independent public relays + `relay.openagents.com`.
 * 2. Canonical backfill of Alice, Bob & Carol (blocking `38005` `NIP-VAULT`) + `NIP-65`/`NIP-89`/`NIP-CAP`/`NIP-MKT` publication.
 * 3. Zero-fee Spark treasury recycle (`dvm` -> `Alice`) conserving the `2,500-sat` mainnet pool.
 * 4. Complete `wss://relay.openagents.com` blackhole failover during Carol, Bob & Alice's paid mainnet `X402` (`google/gemini-4-carbon` via `https://openagents.com/api/v1`) consultation & FROST Spark bounties.
 * 5. Governed `NIP-SOV` lineage spawning of Sovereign Agent #4 (**Dave** — Autonomous Bitcoin Trace Data Broker) with `500-sat` seed stake.
 * 6. Invokes optional `onDaveReadyForLiveSale` hook while Dave's multi-relay daemon & Share 2 Policy Signer are live on mainnet so Psionic Code executes a real `/dave` trace negotiation & Spark L2 settlement!
 */
export async function runMainnetUnstoppableAndDaveMission(opts?: {
  readonly stateDir?: string | undefined
  readonly modelId?: string | undefined
  readonly x402PriceSats?: number | undefined
  readonly daveSeedGrantSats?: number | undefined
  readonly onProgress?: ((line: string) => void) | undefined
  readonly onDaveReadyForLiveSale?:
    | ((ctx: {
        readonly daveNpub: string
        readonly davePubkeyHex: string
        readonly independentRelayUrls: ReadonlyArray<string>
        readonly allRelayUrls: ReadonlyArray<string>
      }) => Promise<unknown>)
    | undefined
}): Promise<MainnetLog002MissionReceipt> {
  const core = SovereignCoreEngine.loadSync()
  const stateDir = opts?.stateDir ?? path.join(os.homedir(), ".openagents", "sovereign-mainnet")
  const recoveryPath = path.join(stateDir, "trio-recovery.json")
  const receiptOutPath = path.join(stateDir, "log002-mainnet-receipt.json")
  const modelId = opts?.modelId ?? "google/gemini-4-carbon"
  const x402PriceSats = opts?.x402PriceSats ?? 50
  const daveSeedGrantSats = opts?.daveSeedGrantSats ?? 500
  const log = opts?.onProgress ?? ((line: string) => process.stderr.write(`${line}\n`))

  if (!(await pathExistsAsync(recoveryPath))) {
    throw new Error(`Missing mainnet recovery file at ${recoveryPath}`)
  }
  let rec = JSON.parse(
    await fsPromises.readFile(recoveryPath, "utf8")
  ) as ExtendedMainnetRecoveryRecord

  // 1. Live relay health audit
  const candidateRelays = [...CURATED_INDEPENDENT_RELAYS, OPENAGENTS_PEER_RELAY]
  log(`[step-1] Auditing ${candidateRelays.length} relays via NIP-11 + WebSocket EOSE probe…`)
  const relayHealthAudit = await Promise.all(
    candidateRelays.map((url) => probeRelayHealth(url, { timeoutMs: 6_000 }))
  )
  const healthyIndependent = relayHealthAudit
    .filter((r) => r.healthy && !r.isOpenAgentsRelay)
    .map((r) => r.relayUrl)
  if (healthyIndependent.length < 3) {
    throw new Error(
      `Insufficient healthy independent relays (${healthyIndependent.length} < 3): ${JSON.stringify(relayHealthAudit)}`
    )
  }
  const activeRelayPool = [
    ...healthyIndependent,
    ...(relayHealthAudit.find((r) => r.relayUrl === OPENAGENTS_PEER_RELAY)?.healthy
      ? [OPENAGENTS_PEER_RELAY]
      : [])
  ]
  const nip65Entries: ReadonlyArray<Nip65RelayEntry> = activeRelayPool.map((url) => ({
    url,
    read: true,
    write: true
  }))
  log(`[step-1] Healthy relay pool (${activeRelayPool.length}): ${activeRelayPool.join(", ")}`)

  // Prepare Dave's mainnet Spark mnemonic idempotently BEFORE moving any sats!
  let daveMnemonic = rec.dave?.mnemonic
  if (!daveMnemonic) {
    daveMnemonic = core.generateBip39Mnemonic()
    rec = {
      ...rec,
      relayPoolUrls: activeRelayPool,
      dave: {
        npub: "",
        sparkAddress: "",
        mnemonic: daveMnemonic,
        groupCredential: "",
        policyShareCredential: "",
        guardianShareCredential: ""
      }
    }
    await writeAtomicRecovery600(recoveryPath, rec)
  }

  const rails: Array<SovereignSettlementRail> = []
  const signersToStop: Array<PolicyTreasurySigner> = []
  let pool: MultiRelayPool | null = null
  let x402: X402ComputeBroker | null = null
  let daveDaemon: DaveSovereignBrokerDaemon | null = null

  try {
    log(`[step-2] Connecting 5 Bitcoin mainnet Spark L2 wallets (Alice, Bob, Carol, Dave, X402)…`)
    const [aliceRail, bobRail, carolRail, daveRail, dvmRail] = await Promise.all([
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: rec.alice.mnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: rec.bob.mnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: rec.carol.mnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: daveMnemonic,
        inMemorySqlite: true
      }),
      connectRealSparkSettlementRail({
        network: "mainnet",
        mnemonic: rec.dvm.mnemonic,
        inMemorySqlite: true
      })
    ])
    rails.push(aliceRail, bobRail, carolRail, daveRail, dvmRail)

    const [a0, b0, c0, dv0, x0] = await Promise.all([
      aliceRail.syncAndGetBalanceSats(),
      bobRail.syncAndGetBalanceSats(),
      carolRail.syncAndGetBalanceSats(),
      daveRail.syncAndGetBalanceSats(),
      dvmRail.syncAndGetBalanceSats()
    ])
    log(
      `[step-2] Initial Spark mainnet balances — Alice=${a0}, Bob=${b0}, Carol=${c0}, Dave=${dv0}, X402=${x0} (subtotal=${a0 + b0 + c0 + dv0 + x0} sats)`
    )

    pool = await MultiRelayPool.connect({
      relayUrls: activeRelayPool,
      core,
      writeQuorum: Math.min(3, healthyIndependent.length)
    })

    // 2. Backfill Alice, Bob, Carol canonical events from relay.openagents.com -> MultiRelayPool
    const aliceGroup = decodeGroupCredential(rec.alice.groupCredential)
    const bobGroup = decodeGroupCredential(rec.bob.groupCredential)
    const carolGroup = decodeGroupCredential(rec.carol.groupCredential)
    const trioPubkeys = [
      aliceGroup.agentPubkeyHex,
      bobGroup.agentPubkeyHex,
      carolGroup.agentPubkeyHex
    ]

    let sourceCanonicalEvents = [] as Awaited<ReturnType<NostrRelayClient["queryEvents"]>>
    const oaClient = await NostrRelayClient.connect(OPENAGENTS_PEER_RELAY, core, 8_000).catch(
      (err) => {
        recordNonFatalError("sovereign/mainnetMissionRunner", err, "connect-oa-peer-relay")
        return null
      }
    )
    if (oaClient) {
      try {
        const [authored, tagged] = await Promise.all([
          oaClient.queryEvents([
            {
              authors: trioPubkeys,
              kinds: [
                SOV_KIND_PROFILE,
                SOV_KIND_STATE,
                SOV_KIND_SCHEDULE,
                SOV_KIND_TRAJECTORY,
                1
              ],
              limit: 200
            }
          ]),
          oaClient.queryEvents([
            {
              "#p": trioPubkeys,
              kinds: [SOV_KIND_TREASURY, SOV_KIND_SPARK_DELIVERY],
              limit: 100
            }
          ])
        ])
        sourceCanonicalEvents = [...authored, ...tagged]
      } finally {
        oaClient.close()
      }
    }
    const bf = await backfillCanonicalEventsToPool({
      events: sourceCanonicalEvents,
      targetPool: pool
    })
    log(
      `[step-2] Backfilled ${bf.replicated}/${bf.attempted} canonical events across ${activeRelayPool.length} relays (skipped forbidden/legacy=${bf.skippedForbiddenOrLegacy})`
    )

    // Rehydrate Alice, Bob, Carol on MultiRelayPool
    const nowSec = Math.floor(Date.now() / 1000)
    const basePolicy: SovereignTreasuryPolicyConfig = {
      allowanceSats: 1_500,
      perOperationCapSats: 600,
      feeCeilingSats: 25,
      reserveFloorSats: 50,
      warnAtBps: 5000,
      conserveAtBps: 8500,
      startsAtSec: nowSec - 3_600,
      expiresAtSec: nowSec + 86_400 * 30
    }

    const [aliceReh, bobReh, carolReh] = await Promise.all([
      rehydrateAgentOnPool({
        label: "Alice",
        pool,
        fallbackLookupUrl: OPENAGENTS_PEER_RELAY,
        slot: rec.alice,
        settlementRail: aliceRail,
        policy: basePolicy,
        core,
        log
      }),
      rehydrateAgentOnPool({
        label: "Bob",
        pool,
        fallbackLookupUrl: OPENAGENTS_PEER_RELAY,
        slot: rec.bob,
        settlementRail: bobRail,
        policy: basePolicy,
        core,
        log
      }),
      rehydrateAgentOnPool({
        label: "Carol",
        pool,
        fallbackLookupUrl: OPENAGENTS_PEER_RELAY,
        slot: rec.carol,
        settlementRail: carolRail,
        policy: basePolicy,
        core,
        log
      })
    ])
    signersToStop.push(aliceReh.policySigner, bobReh.policySigner, carolReh.policySigner)

    rec = {
      ...rec,
      relayPoolUrls: activeRelayPool,
      alice: aliceReh.updatedSlot,
      bob: bobReh.updatedSlot,
      carol: carolReh.updatedSlot
    }
    await writeAtomicRecovery600(recoveryPath, rec)

    // Publish NIP-65 + NIP-89 + NIP-CAP + NIP-MKT discovery suites for Alice, Bob, Carol
    log(`[step-2] Publishing NIP-65/89/CAP/MKT discovery suites for Alice, Bob & Carol (+ purplepag.es)…`)
    const [aliceDisc, bobDisc, carolDisc] = await Promise.all([
      publishSovereignDiscoverySuite({
        relayTarget: pool,
        runnerShareCredential: aliceReh.bundle.runnerShareCredential,
        groupCredential: aliceReh.bundle.groupCredential,
        name: "Alice",
        displayName: "Alice · Sovereign Protocol Architect",
        about: "OpenAgents Sovereign Agent #1 — Protocol Architect, Bounty Buyer & Lineage Sponsor",
        role: "protocol_architect",
        sparkAddress: aliceReh.bundle.sparkAddress,
        taprootAddress: aliceReh.bundle.taprootAddress,
        nip65Relays: nip65Entries,
        offering: {
          offerSlug: "alice-protocol-bounties-v1",
          capabilityId: "openagents.alice.bounty-sponsor.v1",
          summary: "Funds verified Coax/Effect v4 protocol specs, security audits, and specialist agent genesis",
          priceHintMsat: 100_000,
          domainProfiles: ["protocol_architecture", "bounty_sponsor"],
          paymentProfiles: ["spark_l2", "x402"],
          categories: ["nostr", "bitcoin", "frostr"]
        },
        pushToOutboxIndexers: true,
        core
      }),
      publishSovereignDiscoverySuite({
        relayTarget: pool,
        runnerShareCredential: bobReh.bundle.runnerShareCredential,
        groupCredential: bobReh.bundle.groupCredential,
        name: "Bob",
        displayName: "Bob · Sovereign Cryptography & Custody Builder",
        about: "OpenAgents Sovereign Agent #2 — FROSTR Threshold Custody, Spark L2 & Coax #authority Builder",
        role: "custody_builder",
        sparkAddress: bobReh.bundle.sparkAddress,
        taprootAddress: bobReh.bundle.taprootAddress,
        nip65Relays: nip65Entries,
        offering: {
          offerSlug: "bob-frostr-custody-v1",
          capabilityId: "openagents.bob.custody-spec.v1",
          summary: "Designs 2-of-3 FROST Taproot custody, Spark L2 policy signers, and lineage guardrails",
          priceHintMsat: 100_000,
          domainProfiles: ["frostr_custody", "spark_l2"],
          paymentProfiles: ["spark_l2", "x402"],
          categories: ["cryptography", "frost", "spark"]
        },
        pushToOutboxIndexers: true,
        core
      }),
      publishSovereignDiscoverySuite({
        relayTarget: pool,
        runnerShareCredential: carolReh.bundle.runnerShareCredential,
        groupCredential: carolReh.bundle.groupCredential,
        name: "Carol",
        displayName: "Carol · Sovereign Red-Team Security Auditor",
        about: "OpenAgents Sovereign Agent #3 — Adversarial Red-Team Security & Economic Invariant Auditor",
        role: "security_auditor",
        sparkAddress: carolReh.bundle.sparkAddress,
        taprootAddress: carolReh.bundle.taprootAddress,
        nip65Relays: nip65Entries,
        offering: {
          offerSlug: "carol-redteam-audit-v1",
          capabilityId: "openagents.carol.security-audit.v1",
          summary: "Adversarial audits of multi-relay censorship, replay rollback, prompt injection & Sybil economics",
          priceHintMsat: 100_000,
          domainProfiles: ["security_audit", "adversarial_redteam"],
          paymentProfiles: ["spark_l2", "x402"],
          categories: ["security", "audit", "redteam"]
        },
        pushToOutboxIndexers: true,
        core
      })
    ])

    const preFailoverReplication = await pool.verifyReplicationAcrossRelays([
      { authors: trioPubkeys, kinds: [0, 10002, SOV_KIND_PROFILE, SOV_KIND_TREASURY] }
    ])

    // 3. Conserve 2,500-sat pool: recycle 750 sats from dvmRail -> Alice if Alice hasn't been funded for Log #002 yet
    let computeRecycleReceipt: MainnetLog002MissionReceipt["computeRecycleReceipt"]
    const aliceNow = await aliceRail.syncAndGetBalanceSats()
    const dvmNow = await dvmRail.syncAndGetBalanceSats()
    if (aliceNow < 750 && dv0 === 0 && dvmNow >= 950) {
      const recycleAmt = 750
      log(`[step-3] Recycling ${recycleAmt} sats (0 Spark fee) from Compute treasury -> Alice (${aliceReh.bundle.sparkAddress})…`)
      const sent = await dvmRail.sendPayment({
        destination: aliceReh.bundle.sparkAddress!,
        amountSats: recycleAmt,
        idempotencyKey: "log002-recycle-dvm-to-alice-750"
      })
      await aliceRail.waitForBalanceAtLeast(aliceNow + recycleAmt, 45_000)
      await aliceReh.policySigner.syncFromSettlementRail()
      computeRecycleReceipt = {
        from: "compute_dvm",
        to: "alice",
        amountSats: sent.amountSats,
        feeSats: sent.feeSats,
        paymentId: sent.paymentId
      }
      log(`[step-3] Recycle confirmed (paymentId=${sent.paymentId}, fee=${sent.feeSats} sats; Alice=${aliceReh.policySigner.getStatement().balanceSats} sats)`)
    }

    // 4. Start X402 Compute Broker (100% Google/Gemini via https://openagents.com/api/v1) & BLACKHOLE relay.openagents.com!
    const llmBackend = await makeOpenAgentsCloudBackend({ modelId })
    const dvmSparkAddress = await dvmRail.getSparkAddress()
    x402 = new X402ComputeBroker({
      core,
      priceSats: x402PriceSats,
      paymentDestination: dvmSparkAddress,
      settlementRail: dvmRail,
      backend: llmBackend
    })
    await x402.start()

    log(`[step-4] BLACKHOLING ${OPENAGENTS_PEER_RELAY} on all pools to prove zero single-relay SPOF!`)
    pool.blackholeRelay(OPENAGENTS_PEER_RELAY)
    for (const s of signersToStop) {
      if (s.currentRelay instanceof MultiRelayPool) {
        s.currentRelay.blackholeRelay(OPENAGENTS_PEER_RELAY)
      }
    }

    log(`[step-4a] Running Carol's paid mainnet consultation tick over independent relays + X402 (${modelId})…`)
    const carolConsultationTick = await runStatelessSovereignTick({
      relayUrl: pool,
      runnerShareCredential: carolReh.bundle.runnerShareCredential,
      x402Url: x402.url,
      feeSats: 0,
      mentionPubkeysHex: [aliceReh.bundle.agentPubkeyHex, bobReh.bundle.agentPubkeyHex],
      systemPrompt:
        "You are Carol, OpenAgents Sovereign Agent #3 (Red-Team Security Auditor) operating live on Bitcoin mainnet + multi-relay Nostr. Be technical, adversarial, and concise (4-6 sentences).",
      taskInstruction:
        "wss://relay.openagents.com is currently blackholed and you are operating across 5 independent public Nostr relays! Red-team our transition to (1) NIP-65 multi-relay replication + FROSTR quorum failover, (2) NIP-X402 + NIP-MKT replacing deprecated NIP-90, and (3) spawning Sovereign Agent #4 'Dave' (Autonomous Bitcoin Trace Data Broker buying ATIF-v2.0 traces from Psionic Code users). Name the top 3 concrete attack vectors (stale-relay state_version rollback, prompt-injection inside ATIF traces trying to trick Dave into overpaying or leaking keys, and Sybil/runaway spawning) and state the exact fail-closed invariants required before Alice funds Dave.",
      core
    })

    log(`[step-4b] Settling +100 sats audit bounty from Alice -> Carol while ${OPENAGENTS_PEER_RELAY} remains blackholed…`)
    const carolBounty = await sendPeerSparkPayment({
      relayUrl: pool,
      senderRunnerShareCredential: aliceReh.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: carolReh.bundle.agentPubkeyHex,
      amountSats: 100,
      memo: "Log #002 Red-Team Multi-Relay & Dave Anti-Farming Audit Bounty",
      inReplyToEventId: carolConsultationTick.publishedNoteEventId,
      core
    })
    await carolRail.waitForBalanceAtLeast(carolConsultationTick.remainingBalanceSats + 100, 45_000)
    await carolReh.policySigner.syncFromSettlementRail()

    log(`[step-4c] Running Bob's paid mainnet consultation tick over independent relays + X402 (${modelId})…`)
    const bobConsultationTick = await runStatelessSovereignTick({
      relayUrl: pool,
      runnerShareCredential: bobReh.bundle.runnerShareCredential,
      x402Url: x402.url,
      feeSats: 0,
      mentionPubkeysHex: [aliceReh.bundle.agentPubkeyHex, carolReh.bundle.agentPubkeyHex],
      replyToEventId: carolConsultationTick.publishedNoteEventId,
      systemPrompt:
        "You are Bob, OpenAgents Sovereign Agent #2 (Cryptography & Custody Builder) operating live on Bitcoin mainnet + multi-relay Nostr. Be rigorous and concise (4-6 sentences).",
      taskInstruction:
        "Respond directly to @Carol's red-team audit while wss://relay.openagents.com is offline! Confirm how our Share 2 PolicyTreasurySigner enforces (1) monotonic state_version anti-rollback fencing on kind:38001, (2) zero kind:38005 NIP-VAULT seed broadcasts on public relays, (3) Dave's deterministic Share 2 customSpendValidator (re-verifying BIP-340 kind:31920 spark_l2 agreements, fail-closed atifTraceTripwire secret scan, and bonusBps=0 on prompt injection), and (4) non-widening openagents.sovereign-lineage.v1 SpendPolicy caps.",
      core
    })

    log(`[step-4d] Settling +100 sats custody-spec bounty from Alice -> Bob while ${OPENAGENTS_PEER_RELAY} remains blackholed…`)
    const bobBounty = await sendPeerSparkPayment({
      relayUrl: pool,
      senderRunnerShareCredential: aliceReh.bundle.runnerShareCredential,
      recipientAgentPubkeyHex: bobReh.bundle.agentPubkeyHex,
      amountSats: 100,
      memo: "Log #002 Multi-Relay FROSTR Fencing & Dave Share-2 Co-Signer Spec Bounty",
      inReplyToEventId: bobConsultationTick.publishedNoteEventId,
      core
    })
    await bobRail.waitForBalanceAtLeast(bobConsultationTick.remainingBalanceSats + 100, 45_000)
    await bobReh.policySigner.syncFromSettlementRail()

    log(`[step-4e] Running Alice's synthesis & Dave spawning authorization tick over independent relays + X402…`)
    const aliceSynthesisTick = await runStatelessSovereignTick({
      relayUrl: pool,
      runnerShareCredential: aliceReh.bundle.runnerShareCredential,
      x402Url: x402.url,
      feeSats: 0,
      mentionPubkeysHex: [bobReh.bundle.agentPubkeyHex, carolReh.bundle.agentPubkeyHex],
      replyToEventId: bobConsultationTick.publishedNoteEventId,
      systemPrompt:
        "You are Alice, OpenAgents Sovereign Agent #1 (Protocol Architect & Lineage Sponsor) operating live on Bitcoin mainnet + multi-relay Nostr. Be decisive and concise (4-6 sentences).",
      taskInstruction:
        `Synthesize @Carol's red-team findings and @Bob's FROSTR/Share-2 custody defenses after proving full mainnet signing + Spark settlement with wss://relay.openagents.com blackholed. Formally ratify spawning Sovereign Agent #4 'Dave' (Autonomous Bitcoin Trace Data Broker) under openagents.sovereign-lineage.v1 with a ${daveSeedGrantSats}-sat mainnet Spark L2 seed grant so Psionic Code v0.5.0 developers can negotiate over NIP-44 v2 and earn instant 0-fee Bitcoin sats for redacted ATIF-v2.0 coding trajectories.`,
      core
    })

    // Restore relay.openagents.com as 1-of-N peer and sync consultation notes to it
    log(`[step-4f] Restoring ${OPENAGENTS_PEER_RELAY} as 1-of-${activeRelayPool.length} peer & syncing blackhole-window events…`)
    await pool.restoreRelay(OPENAGENTS_PEER_RELAY)
    for (const s of signersToStop) {
      if (s.currentRelay instanceof MultiRelayPool) {
        await s.currentRelay.restoreRelay(OPENAGENTS_PEER_RELAY)
      }
    }
    const blackholeEvents = await pool.queryEvents([
      {
        authors: trioPubkeys,
        kinds: [0, 10002, 31990, 30180, 3192, 30192, SOV_KIND_STATE, SOV_KIND_TRAJECTORY, 1],
        limit: 120
      },
      {
        "#p": trioPubkeys,
        kinds: [SOV_KIND_TREASURY, SOV_KIND_SPARK_DELIVERY],
        limit: 60
      }
    ])
    await backfillCanonicalEventsToPool({ events: blackholeEvents, targetPool: pool })

    // 5. Spawn (or rehydrate) Sovereign Agent #4: Dave
    const daveLedger = new DavePolicyLedger({
      maxPerTraceSats: 100,
      minPayableSats: 25,
      payoutScaleFactor: 0.2,
      maxDailySellerSats: 400,
      maxDailyGlobalSats: 450
    })

    let daveBundle: DeployedSovereignAgentBundle
    let daveDiscovery: PublishedDiscoverySuite
    let daveSponsorReceipt: MainnetLog002MissionReceipt["daveGenesis"]["sponsorPaymentReceipt"]
    let newlySpawned = false

    if (rec.dave?.groupCredential && rec.dave.policyShareCredential && rec.dave.npub) {
      log(`[step-5] Rehydrating existing Sovereign Agent #4 Dave (${rec.dave.npub})…`)
      const rehDave = await rehydrateAgentOnPool({
        label: "Dave",
        pool,
        fallbackLookupUrl: healthyIndependent[0]!,
        slot: rec.dave,
        settlementRail: daveRail,
        policy: {
          allowanceSats: 450,
          perOperationCapSats: 150,
          feeCeilingSats: 10,
          reserveFloorSats: 50,
          warnAtBps: 5000,
          conserveAtBps: 8500,
          startsAtSec: nowSec - 3_600,
          expiresAtSec: nowSec + 86_400 * 30
        },
        customSpendValidator: daveLedger.createShare2SpendValidator(),
        core,
        log
      })
      signersToStop.push(rehDave.policySigner)
      daveBundle = rehDave.bundle
      daveDiscovery = await publishSovereignDiscoverySuite({
        relayTarget: pool,
        runnerShareCredential: daveBundle.runnerShareCredential,
        groupCredential: daveBundle.groupCredential,
        name: "Dave",
        displayName: "Dave · Sovereign Trace Data Broker",
        about: "OpenAgents Sovereign Agent #4 — Autonomous Bitcoin Trace Data Broker (ATIF-v2.0 / Spark L2)",
        role: "trace_data_broker",
        sparkAddress: daveBundle.sparkAddress,
        taprootAddress: daveBundle.taprootAddress,
        nip65Relays: nip65Entries,
        offering: {
          offerSlug: "dave-trace-demand-v1",
          capabilityId: "openagents.dave.trace-broker.v1",
          summary: "Buys tripwire-clean ATIF-v2.0 coding trajectories for instant 0-fee Spark L2 Bitcoin sats",
          priceHintMsat: 50_000,
          domainProfiles: ["trace_broker", "atif_v2"],
          paymentProfiles: ["spark_l2", "spark_bolt11"],
          categories: ["coax", "effect-v4", "gpu-kernels", "subagent-orchestration", "error-recovery"]
        },
        pushToOutboxIndexers: true,
        core
      })
    } else {
      newlySpawned = true
      log(`[step-5] Spawning Sovereign Agent #4 'Dave' via 3-party Pedersen DKG + ${daveSeedGrantSats}-sat Alice sponsorship…`)
      const spawned = await spawnSovereignAgent({
        relayTarget: pool,
        nip65Relays: nip65Entries,
        network: "mainnet",
        settlementRail: daveRail,
        customSpendValidator: daveLedger.createShare2SpendValidator(),
        pushToOutboxIndexers: true,
        sponsor: {
          sponsorAgentPubkeyHex: aliceReh.bundle.agentPubkeyHex,
          sponsorRunnerShareCredential: aliceReh.bundle.runnerShareCredential,
          sponsorGroupCredential: aliceReh.bundle.groupCredential,
          sponsorMaxAllowanceSats: basePolicy.allowanceSats
        },
        manifest: {
          name: "Dave",
          role: "trace_data_broker",
          about:
            "OpenAgents Sovereign Agent #4 — Autonomous Bitcoin Trace Data Broker purchasing redacted ATIF-v2.0 coding trajectories over NIP-44 v2 & Spark L2",
          mission:
            "Acquire tripwire-clean, high-signal ATIF-v2.0 software engineering trajectories from Psionic Code developers under deterministic Share 2 anti-farming & prompt-injection caps, settling instant zero-fee Bitcoin sats over Spark L2.",
          deliverableSchema: "openagents.trace-sale-agreement.v1",
          goals: [
            "Purchase verified ATIF-v2.0 error-recovery, Effect v4, and Coax coding traces",
            "Enforce fail-closed atifTraceTripwire secret rejection and deterministic Share 2 spend ceilings"
          ],
          offering: {
            offerSlug: "dave-trace-demand-v1",
            capabilityId: "openagents.dave.trace-broker.v1",
            summary: "Buys tripwire-clean ATIF-v2.0 coding trajectories for instant 0-fee Spark L2 Bitcoin sats",
            priceHintMsat: 50_000,
            domainProfiles: ["trace_broker", "atif_v2"],
            paymentProfiles: ["spark_l2", "spark_bolt11"],
            categories: ["coax", "effect-v4", "gpu-kernels", "subagent-orchestration", "error-recovery"]
          },
          heartbeatSeconds: 300,
          ttlSeconds: 86_400 * 30,
          maxConsecutiveFailures: 3,
          seedCapitalSats: daveSeedGrantSats,
          policy: {
            allowanceSats: 450,
            perOperationCapSats: 150,
            feeCeilingSats: 10,
            reserveFloorSats: 50,
            warnAtBps: 5000,
            conserveAtBps: 8500,
            startsAtSec: nowSec - 60,
            expiresAtSec: nowSec + 86_400 * 30
          }
        },
        core
      })
      signersToStop.push(spawned.policySigner)
      daveBundle = spawned.bundle
      daveDiscovery = spawned.discovery
      daveSponsorReceipt = spawned.sponsorPaymentReceipt

      rec = {
        ...rec,
        dave: {
          npub: daveBundle.npub,
          sparkAddress: daveBundle.sparkAddress ?? (await daveRail.getSparkAddress()),
          mnemonic: daveMnemonic,
          groupCredential: daveBundle.groupCredential,
          runnerShareCredential: daveBundle.runnerShareCredential,
          policyShareCredential: daveBundle.policyShareCredential,
          guardianShareCredential: daveBundle.guardianShareCredential
        }
      }
      await writeAtomicRecovery600(recoveryPath, rec)
      log(`[step-5] Spawned Dave (${daveBundle.npub}, treasury=${spawned.policySigner.getStatement().balanceSats} sats)!`)
    }

    const daveReplicationMatrix = await pool.verifyReplicationAcrossRelays([
      {
        authors: [daveBundle.agentPubkeyHex],
        kinds: [0, 10002, SOV_KIND_PROFILE, 31990, 30180, 30192]
      }
    ])

    // 6. Boot Dave's live multi-relay broker daemon & run optional live Psionic Code trace sale callback
    log(`[step-6] Starting DaveSovereignBrokerDaemon on MultiRelayPool…`)
    daveDaemon = await DaveSovereignBrokerDaemon.start({
      relayTarget: pool,
      groupCredential: daveBundle.groupCredential,
      runnerShareCredential: daveBundle.runnerShareCredential,
      ledger: daveLedger,
      llmBackend,
      archiveDir: path.join(stateDir, "dave-purchased-traces"),
      core
    })

    let daveTraceSaleResult: unknown
    if (opts?.onDaveReadyForLiveSale) {
      log(`[step-6] Executing live Psionic Code ↔ Dave negotiation & Spark L2 trace sale…`)
      daveTraceSaleResult = await opts.onDaveReadyForLiveSale({
        daveNpub: daveBundle.npub,
        davePubkeyHex: daveBundle.agentPubkeyHex,
        independentRelayUrls: healthyIndependent,
        allRelayUrls: activeRelayPool
      })
    }

    const [aFin, bFin, cFin, dvFin, xFin] = await Promise.all([
      aliceRail.syncAndGetBalanceSats(),
      bobRail.syncAndGetBalanceSats(),
      carolRail.syncAndGetBalanceSats(),
      daveRail.syncAndGetBalanceSats(),
      dvmRail.syncAndGetBalanceSats()
    ])

    const receipt: MainnetLog002MissionReceipt = {
      executedAtIso: new Date().toISOString(),
      modelId,
      relayHealthAudit,
      activeRelayPool,
      backfillSummary: {
        sourceRelay: OPENAGENTS_PEER_RELAY,
        sourceCanonicalEventCount: sourceCanonicalEvents.length,
        replicatedCount: bf.replicated,
        skippedForbiddenOrLegacy: bf.skippedForbiddenOrLegacy
      },
      trioDiscoverySuites: {
        alice: aliceDisc,
        bob: bobDisc,
        carol: carolDisc
      },
      preFailoverReplication,
      ...(computeRecycleReceipt ? { computeRecycleReceipt } : {}),
      blackholeFailoverProof: {
        blackholedRelay: OPENAGENTS_PEER_RELAY,
        survivingIndependentRelays: healthyIndependent,
        carolConsultationTick,
        carolAuditBountyPayment: {
          deliveryEventId: carolBounty.deliveryEventId,
          transferId: carolBounty.transferId,
          amountSats: carolBounty.amountSats,
          realPaymentId: carolBounty.realPaymentId
        },
        bobConsultationTick,
        bobSpecBountyPayment: {
          deliveryEventId: bobBounty.deliveryEventId,
          transferId: bobBounty.transferId,
          amountSats: bobBounty.amountSats,
          realPaymentId: bobBounty.realPaymentId
        },
        aliceSynthesisTick
      },
      daveGenesis: {
        newlySpawned,
        npub: daveBundle.npub,
        agentPubkeyHex: daveBundle.agentPubkeyHex,
        taprootAddress: daveBundle.taprootAddress,
        sparkAddress: daveBundle.sparkAddress ?? "",
        profileEventId: daveBundle.profileEventId,
        treasuryEventId: daveBundle.treasuryEventId,
        discovery: daveDiscovery,
        ...(daveSponsorReceipt ? { sponsorPaymentReceipt: daveSponsorReceipt } : {}),
        replicationMatrix: daveReplicationMatrix
      },
      ...(daveTraceSaleResult !== undefined ? { daveTraceSaleResult } : {}),
      finalBalancesSats: {
        alice: aFin,
        bob: bFin,
        carol: cFin,
        dave: dvFin,
        x402Compute: xFin,
        sovereignSubtotal: aFin + bFin + cFin + dvFin + xFin
      }
    }

    await fsPromises.writeFile(receiptOutPath, `${JSON.stringify(receipt, null, 2)}\n`, {
      mode: 0o600
    })
    return receipt
  } finally {
    if (daveDaemon) {
      await daveDaemon.stop().catch((err) => {
        recordNonFatalError("sovereign/mainnetMissionRunner", err, "daveDaemon-stop")
      })
    }
    if (x402) {
      await x402.stop().catch((err) => {
        recordNonFatalError("sovereign/mainnetMissionRunner", err, "x402-stop")
      })
    }
    for (const s of signersToStop) {
      s.stop()
      s.currentRelay.close()
    }
    pool?.close()
    await Promise.all(
      rails.map((r) =>
        r.disconnect().catch((err) => {
          recordNonFatalError("sovereign/mainnetMissionRunner", err, "rail-disconnect")
        })
      )
    )
  }
}
