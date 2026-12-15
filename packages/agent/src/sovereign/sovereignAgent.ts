import crypto from "node:crypto"
import { BifrostNode } from "./bifrostNode.ts"
import {
  bytesToHex,
  decodeGroupCredential,
  decodeShareCredential,
  encodeNpub,
  sha256Bytes,
  type SignedNostrEvent
} from "./credentials.ts"
import { SovereignComputeError } from "./errors.ts"
import {
  NIP90_KIND_FEEDBACK,
  NIP90_KIND_TEXT_GEN_REQ,
  NIP90_KIND_TEXT_GEN_RES,
  SOV_KIND_PAYMENT_PROOF,
  type SovereignPaymentProofPayload
} from "./nip90ComputeDvm.ts"
import { NostrRelayClient, type NostrSubscriptionHandle } from "./nostrRelayClient.ts"
import {
  computeGuardianSweepSighash,
  computeSovereignTaprootSighash,
  PolicyTreasurySigner,
  SOV_KIND_PROFILE,
  SOV_KIND_SCHEDULE,
  SOV_KIND_SPARK_DELIVERY,
  SOV_KIND_STATE,
  SOV_KIND_TRAJECTORY,
  SOV_KIND_TREASURY,
  type SovereignSparkDeliveryPayload,
  type SovereignTaprootSpendIntent,
  type SovereignTreasuryPolicyConfig,
  type SovereignTreasuryReceiptV2,
  type SovereignTreasuryStatementV2
} from "./policyTreasurySigner.ts"
import type { SovereignSettlementRail } from "./realSparkRail.ts"
import {
  SovereignCoreEngine,
  type SovereignBitcoinNetwork
} from "./sovereignCoreWasm.ts"
import {
  runRelayPedersenDkgCeremony,
  runRelayProactiveReshare
} from "./relayDkgAndReshare.ts"
import { SOV_KIND_SPARK_VAULT } from "./thresholdSparkVault.ts"

export interface SovereignAgentProfilePayload {
  readonly schema: "openagents.sovereign-profile.v2"
  readonly name: string
  readonly about: string
  readonly autonomyLevel: "supervised" | "bounded" | "autonomous"
  readonly network: SovereignBitcoinNetwork
  readonly groupCredential: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly sparkAddress?: string
  readonly policySignerIndex: number
  readonly guardianIndex: number
  readonly createdAtSec: number
}

export interface SovereignAgentStatePayload {
  readonly schema: "openagents.sovereign-state.v1"
  readonly goals: ReadonlyArray<string>
  readonly memory: ReadonlyArray<{
    readonly tick: number
    readonly summary: string
    readonly jobEventId: string
    readonly noteEventId: string
    readonly spentSats: number
    readonly timestampSec: number
  }>
  readonly tickCount: number
  readonly totalSpentSats: number
  readonly totalEarnedSats?: number
  readonly processedInboxIds?: ReadonlyArray<string>
  readonly processedDeliveryIds?: ReadonlyArray<string>
  readonly lastBalanceSats: number
  readonly lastUpdatedSec: number
}

export interface DeployedSovereignAgentBundle {
  readonly keyGenerationMode: "pedersen_dkg" | "trusted_dealer"
  readonly agentPubkeyHex: string
  readonly npub: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly sparkAddress?: string
  readonly network: SovereignBitcoinNetwork
  readonly groupCredential: string
  /** Share 1 (index 0): given ONLY to stateless ephemeral runners. */
  readonly runnerShareCredential: string
  /** Share 2 (index 1): given ONLY to the independent Policy & Treasury Signer. */
  readonly policyShareCredential: string
  /** Share 3 (index 2): kept offline/cold by the human Guardian for freeze & recovery. */
  readonly guardianShareCredential: string
  readonly profileEventId: string
  readonly stateEventId: string
  readonly scheduleEventId: string
  readonly treasuryEventId: string
  readonly sparkSeedVaultEventId?: string
}

export interface StatelessTickResult {
  readonly agentName: string
  readonly agentPubkeyHex: string
  readonly npub: string
  readonly tickNumber: number
  readonly jobEventId: string
  readonly dvmResponseText: string
  readonly publishedNoteEventId: string
  readonly trajectoryEventId: string
  readonly updatedStateEventId: string
  readonly spentSats: number
  readonly feeSats: number
  readonly realPaymentId?: string
  readonly realBitcoinMoved?: boolean
  readonly earnedSatsThisTick: number
  readonly inboxMessagesRead: number
  readonly repliedToEventId?: string
  readonly remainingBalanceSats: number
  readonly taprootSpendSighashHex: string
  readonly taprootSig64Hex: string
}

function newestReplaceable(events: ReadonlyArray<SignedNostrEvent>): SignedNostrEvent | null {
  if (events.length === 0) return null
  return [...events].sort((a, b) =>
    b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
  )[0]!
}

/**
 * Programmatically deploys a Sovereign Agent onto a Nostr relay:
 * 1. Deals a 2-of-3 FROSTR keyset (`Share 1` Runner, `Share 2` Policy/Treasury, `Share 3` Guardian).
 * 2. Boots `PolicyTreasurySigner` (`Share 2`) and publishes initial `sovereign-treasury-statement.v2` (`kind: 38004`).
 * 3. Threshold-signs (`Share 1 + Share 2` via Bifrost over the relay) and publishes:
 *    - `kind: 38000` Agent Profile (`bfgroup1...` + `bc1p.../bcrt1p...` Taproot address)
 *    - `kind: 38002` Agent Schedule
 *    - `kind: 38001` NIP-44 threshold-encrypted initial `AgentState`
 */
export async function deploySovereignAgent(opts: {
  readonly relayUrl: string
  readonly name: string
  readonly about: string
  readonly goals: ReadonlyArray<string>
  readonly network: SovereignBitcoinNetwork
  readonly initialBalanceSats: number
  readonly heartbeatSeconds?: number
  readonly policy: SovereignTreasuryPolicyConfig
  readonly usePedersenDkg?: boolean
  readonly settlementRail?: SovereignSettlementRail
  readonly sparkVaultSeedMnemonic?: string
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly bundle: DeployedSovereignAgentBundle
  readonly policySigner: PolicyTreasurySigner
  readonly policyRelay: NostrRelayClient
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const keyGenerationMode = opts.usePedersenDkg ? "pedersen_dkg" : "trusted_dealer"
  const keyset = opts.usePedersenDkg
    ? await runRelayPedersenDkgCeremony({
        relayUrl: opts.relayUrl,
        threshold: 2,
        totalSigners: 3,
        network: opts.network,
        core
      })
    : core.dealThresholdKeyset({
        threshold: 2,
        totalSigners: 3,
        network: opts.network
      })

  const runnerShareCredential = keyset.shareCredentials[0]!
  const policyShareCredential = keyset.shareCredentials[1]!
  const guardianShareCredential = keyset.shareCredentials[2]!

  const sparkAddress = opts.settlementRail
    ? await opts.settlementRail.getSparkAddress()
    : undefined
  const policyRelay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: keyset.shares[1]!.transportSecretHex
  })
  const policySigner = new PolicyTreasurySigner({
    core,
    relay: policyRelay,
    group: keyset.group,
    share: keyset.shares[1]!,
    taprootPubkeyHex: keyset.taprootPubkeyHex,
    taprootAddress: keyset.taprootAddress,
    ...(sparkAddress ? { sparkAddress } : {}),
    ...(opts.settlementRail ? { settlementRail: opts.settlementRail } : {}),
    initialBalanceSats: opts.initialBalanceSats,
    policy: opts.policy,
    guardianIndex: 2
  })
  policySigner.start()
  const treasuryEv = await policySigner.publishStatement()

  const deployRelay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: keyset.shares[0]!.transportSecretHex
  })
  const deployNode = new BifrostNode({
    core,
    relay: deployRelay,
    group: keyset.group,
    share: keyset.shares[0]!
  })
  deployNode.start()

  try {
    const nowSec = Math.floor(Date.now() / 1000)
    const profilePayload: SovereignAgentProfilePayload = {
      schema: "openagents.sovereign-profile.v2",
      name: opts.name,
      about: opts.about,
      autonomyLevel: "bounded",
      network: opts.network,
      groupCredential: keyset.groupCredential,
      taprootPubkeyHex: keyset.taprootPubkeyHex,
      taprootAddress: keyset.taprootAddress,
      ...(sparkAddress ? { sparkAddress } : {}),
      policySignerIndex: 1,
      guardianIndex: 2,
      createdAtSec: nowSec
    }

    const profileEv = await deployNode.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: SOV_KIND_PROFILE,
        tags: [
          ["d", "profile"],
          ["threshold", "2", "3"],
          ["taproot", keyset.taprootAddress],
          ...(sparkAddress ? [["spark", sparkAddress]] : []),
          ["signer", keyset.group.members[1]!.transportPubkeyHex, "policy_treasury"],
          ["signer", keyset.group.members[2]!.transportPubkeyHex, "guardian"]
        ],
        content: JSON.stringify(profilePayload)
      },
      [1]
    )
    const profPub = await deployRelay.publishEvent(profileEv)
    if (!profPub.accepted) {
      throw new Error(`Relay rejected sovereign profile: ${profPub.message}`)
    }

    const heartbeat = opts.heartbeatSeconds ?? 900
    const scheduleEv = await deployNode.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: SOV_KIND_SCHEDULE,
        tags: [
          ["d", "schedule"],
          ["heartbeat", String(heartbeat)],
          ["next_tick", String(nowSec + heartbeat)],
          ["active", "true"]
        ],
        content: ""
      },
      [1]
    )
    const schedPub = await deployRelay.publishEvent(scheduleEv)
    if (!schedPub.accepted) {
      throw new Error(`Relay rejected sovereign schedule: ${schedPub.message}`)
    }

    const initialState: SovereignAgentStatePayload = {
      schema: "openagents.sovereign-state.v1",
      goals: opts.goals,
      memory: [],
      tickCount: 0,
      totalSpentSats: 0,
      lastBalanceSats: opts.initialBalanceSats,
      lastUpdatedSec: nowSec
    }
    const encryptedState = await deployNode.thresholdEncryptNip44({
      peerPubkeyX32Hex: keyset.agentPubkeyHex,
      plaintext: JSON.stringify(initialState),
      peerIndices: [1],
      purpose: "agent_state"
    })
    const stateEv = await deployNode.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: SOV_KIND_STATE,
        tags: [
          ["d", "state"],
          ["encrypted", "nip44-frostr-v1"],
          ["state_version", "0"]
        ],
        content: encryptedState
      },
      [1]
    )
    const stPub = await deployRelay.publishEvent(stateEv)
    if (!stPub.accepted) {
      throw new Error(`Relay rejected sovereign state: ${stPub.message}`)
    }

    let sparkSeedVaultEventId: string | undefined
    if (opts.sparkVaultSeedMnemonic) {
      const sealedSeed = await deployNode.thresholdEncryptNip44({
        peerPubkeyX32Hex: keyset.agentPubkeyHex,
        plaintext: JSON.stringify({
          schema: "openagents.spark-seed-vault.v1",
          agentPubkeyHex: keyset.agentPubkeyHex,
          ...(sparkAddress ? { sparkAddress } : {}),
          mnemonic: opts.sparkVaultSeedMnemonic
        }),
        peerIndices: [1],
        purpose: "nip_vault_spark_seed"
      })
      const seedVaultEv = await deployNode.thresholdSignNostrEvent(
        {
          created_at: nowSec,
          kind: SOV_KIND_SPARK_VAULT,
          tags: [
            ["d", "spark-seed-vault"],
            ["encrypted", "nip44-frostr-vault-v1"]
          ],
          content: sealedSeed
        },
        [1]
      )
      const svPub = await deployRelay.publishEvent(seedVaultEv)
      if (!svPub.accepted) {
        throw new Error(`Relay rejected NIP-VAULT Spark seed backup: ${svPub.message}`)
      }
      sparkSeedVaultEventId = seedVaultEv.id
    }

    return {
      bundle: {
        keyGenerationMode,
        agentPubkeyHex: keyset.agentPubkeyHex,
        npub: keyset.npub,
        taprootPubkeyHex: keyset.taprootPubkeyHex,
        taprootAddress: keyset.taprootAddress,
        ...(sparkAddress ? { sparkAddress } : {}),
        network: opts.network,
        groupCredential: keyset.groupCredential,
        runnerShareCredential,
        policyShareCredential,
        guardianShareCredential,
        profileEventId: profileEv.id,
        stateEventId: stateEv.id,
        scheduleEventId: scheduleEv.id,
        treasuryEventId: treasuryEv.id,
        ...(sparkSeedVaultEventId ? { sparkSeedVaultEventId } : {})
      },
      policySigner,
      policyRelay
    }
  } finally {
    deployNode.stop()
    deployRelay.close()
  }
}

/**
 * Executes ONE 100% stateless, zero-disk Sovereign Agent tick:
 * - Given ONLY `relayUrl` and `runnerShareCredential` (`bfshare1...`).
 * - Discovers Profile (`bfgroup1...`), Treasury Statement, and encrypted State from the relay.
 * - Decrypts State in RAM via 2-of-3 Bifrost ECDH with Share 2 (Policy Signer).
 * - Requests LLM inference over NIP-90 (`kind: 5050`), pays `kind: 7000` via 2-of-3 FROST
 *   Taproot co-signing with Share 2, receives real LLM output (`kind: 6050`), publishes a
 *   threshold-signed `kind: 1` note + `kind: 38030` trajectory, re-encrypts updated State
 *   to `kind: 38001`, and closes cleanly with zero local files.
 */
export async function runStatelessSovereignTick(opts: {
  readonly relayUrl: string
  readonly runnerShareCredential: string
  readonly maxBidSats?: number
  readonly feeSats?: number
  readonly dvmPubkeyHex?: string
  readonly taskInstruction?: string
  readonly mentionPubkeysHex?: ReadonlyArray<string>
  readonly replyToEventId?: string
  readonly timeoutMs?: number
  readonly core?: SovereignCoreEngine
}): Promise<StatelessTickResult> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const timeoutMs = opts.timeoutMs ?? 120_000
  const share = decodeShareCredential(opts.runnerShareCredential)
  const agentPubkeyHex = share.agentPubkeyHex
  const npub = encodeNpub(agentPubkeyHex)

  const relay = await NostrRelayClient.connect(opts.relayUrl, core, {
    timeoutMs,
    authSecretHex: share.transportSecretHex
  })
  let runnerNode: BifrostNode | null = null
  let dvmSub = null as NostrSubscriptionHandle | null

  try {
    // 1. Fetch Profile (38000), State (38001), Treasury (38004), Mentions (1), and Spark Deliveries (3191)
    const [profileEvents, stateEvents, treasuryEvents, mentionEvents, deliveryEvents] =
      await Promise.all([
        relay.queryEvents([{ authors: [agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }], timeoutMs),
        relay.queryEvents([{ authors: [agentPubkeyHex], kinds: [SOV_KIND_STATE] }], timeoutMs),
        relay.queryEvents([{ kinds: [SOV_KIND_TREASURY], "#p": [agentPubkeyHex] }], timeoutMs),
        relay.queryEvents([{ kinds: [1], "#p": [agentPubkeyHex], limit: 24 }], timeoutMs),
        relay.queryEvents(
          [{ kinds: [SOV_KIND_SPARK_DELIVERY], "#p": [agentPubkeyHex], limit: 24 }],
          timeoutMs
        )
      ])

    const profileEv = newestReplaceable(profileEvents)
    const stateEv = newestReplaceable(stateEvents)
    const treasuryEv = newestReplaceable(treasuryEvents)
    if (!profileEv || !stateEv || !treasuryEv) {
      throw new Error(
        `Missing relay records for sovereign agent ${npub} (profile=${Boolean(profileEv)}, state=${Boolean(stateEv)}, treasury=${Boolean(treasuryEv)})`
      )
    }

    const profile = JSON.parse(profileEv.content) as SovereignAgentProfilePayload
    const group = decodeGroupCredential(profile.groupCredential)
    const treasuryStmt = JSON.parse(treasuryEv.content) as SovereignTreasuryStatementV2
    const policyIndex = profile.policySignerIndex
    const feeSats = opts.feeSats ?? (treasuryStmt.realBitcoinBacked ? 0 : 10)

    runnerNode = new BifrostNode({
      core,
      relay,
      group,
      share
    })
    runnerNode.start()

    // 2. Threshold-decrypt AgentState in RAM via 2-of-3 Bifrost ECDH (never reconstructing key)
    const statePlaintext = await runnerNode.thresholdDecryptNip44({
      peerPubkeyX32Hex: agentPubkeyHex,
      payload: stateEv.content,
      peerIndices: [policyIndex],
      purpose: "agent_state",
      timeoutMs
    })
    const prevState = JSON.parse(statePlaintext) as SovereignAgentStatePayload
    const nextTick = prevState.tickCount + 1

    const seenInboxIds = new Set(prevState.processedInboxIds ?? [])
    const seenDeliveryIds = new Set(prevState.processedDeliveryIds ?? [])

    const unreadMentions = mentionEvents
      .filter((ev) => ev.pubkey !== agentPubkeyHex && !seenInboxIds.has(ev.id))
      .sort((a, b) => (a.created_at !== b.created_at ? a.created_at - b.created_at : a.id.localeCompare(b.id)))

    const unreadDeliveries: Array<{ readonly ev: SignedNostrEvent; readonly payload: SovereignSparkDeliveryPayload }> = []
    for (const ev of deliveryEvents) {
      if (seenDeliveryIds.has(ev.id)) continue
      try {
        const parsed = JSON.parse(ev.content) as SovereignSparkDeliveryPayload
        if (
          parsed.schema === "openagents.spark-frost-delivery.v1" &&
          parsed.recipientAgentPubkeyHex === agentPubkeyHex
        ) {
          unreadDeliveries.push({ ev, payload: parsed })
        }
      } catch {
        // ignore malformed delivery
      }
    }

    // Resolve human-readable peer names from relay kind:38000 profiles
    const peerPubkeysToLookup = Array.from(
      new Set([
        ...unreadMentions.map((m) => m.pubkey),
        ...unreadDeliveries.map((d) => d.payload.senderAgentPubkeyHex),
        ...(opts.mentionPubkeysHex ?? [])
      ])
    ).filter((pk) => pk !== agentPubkeyHex)

    const peerNames = new Map<string, string>()
    if (peerPubkeysToLookup.length > 0) {
      const peerProfEvs = await relay.queryEvents(
        [{ authors: peerPubkeysToLookup, kinds: [SOV_KIND_PROFILE] }],
        timeoutMs
      )
      for (const pk of peerPubkeysToLookup) {
        const latest = newestReplaceable(peerProfEvs.filter((e) => e.pubkey === pk))
        if (latest) {
          try {
            const p = JSON.parse(latest.content) as SovereignAgentProfilePayload
            if (p.name) peerNames.set(pk, p.name)
          } catch {
            // ignore
          }
        }
      }
    }
    const labelForPeer = (pk: string) => peerNames.get(pk) ?? encodeNpub(pk).slice(0, 16)

    const earnedSatsThisTick = unreadDeliveries.reduce((acc, d) => acc + d.payload.amountSats, 0)
    const maxBidSats = opts.maxBidSats ?? treasuryStmt.policy.perOperationCapSats

    const promptLines: Array<string> = [
      `Agent: ${profile.name} (${npub}) — ${profile.about}`,
      `Tick: #${nextTick}`,
      `Treasury Balance: ${treasuryStmt.balanceSats} sats (earned: ${treasuryStmt.replenishedSats} sats, spent: ${treasuryStmt.settledSats} sats) at ${profile.taprootAddress}`,
      `Active Goals: ${prevState.goals.join(" | ")}`
    ]
    if (unreadDeliveries.length > 0) {
      promptLines.push(
        `Incoming FROST Spark Bitcoin Payments Received:`,
        ...unreadDeliveries.map(
          (d) =>
            `  - +${d.payload.amountSats} sats from @${labelForPeer(d.payload.senderAgentPubkeyHex)}: "${d.payload.memo}"`
        )
      )
    }
    if (unreadMentions.length > 0) {
      promptLines.push(
        `Unread Nostr Mentions from Peer Sovereign Agents:`,
        ...unreadMentions.map(
          (m) => `  - @${labelForPeer(m.pubkey)} (event ${m.id.slice(0, 10)}): ${m.content}`
        )
      )
    }
    if (peerPubkeysToLookup.length > 0) {
      promptLines.push(
        `Collaborating Peers on Relay: ${peerPubkeysToLookup.map((pk) => `@${labelForPeer(pk)}`).join(", ")}`
      )
    }
    promptLines.push(
      prevState.memory.length > 0
        ? `Previous Tick Summary: ${prevState.memory[prevState.memory.length - 1]!.summary}`
        : "Previous Tick Summary: (cold boot — first autonomous tick)"
    )
    if (opts.taskInstruction) {
      promptLines.push(`Current Task Directive: ${opts.taskInstruction}`)
    } else if (unreadMentions.length > 0) {
      promptLines.push(
        `Respond directly and substantively to your peers' Nostr messages while advancing your active goals.`
      )
    } else {
      promptLines.push(`Produce a concise status update advancing the active goals.`)
    }
    const prompt = promptLines.join("\n")

    // 3. Subscribe to NIP-90 feedback (7000) & result (6050) BEFORE publishing 5050 job request
    let jobEventId = ""
    let paid = false
    let spentSats = 0
    let remainingBalanceSats = treasuryStmt.balanceSats
    let taprootSpendSighashHex = ""
    let taprootSig64Hex = ""
    let realPaymentId: string | undefined
    let realBitcoinMoved: boolean | undefined

    const completionPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new SovereignComputeError({
            jobId: jobEventId || "pending",
            message: `Timed out awaiting NIP-90 payment/result after ${timeoutMs}ms`
          })
        )
      }, timeoutMs)

      dvmSub = relay.subscribe(
        [
          {
            kinds: [NIP90_KIND_FEEDBACK, NIP90_KIND_TEXT_GEN_RES],
            "#p": [agentPubkeyHex],
            since: Math.floor(Date.now() / 1000) - 5
          }
        ],
        (ev) => {
          if (!jobEventId) return
          const eTag = ev.tags.find((t) => t[0] === "e")?.[1]
          if (eTag !== jobEventId) return

          if (ev.kind === NIP90_KIND_FEEDBACK) {
            const statusTag = ev.tags.find((t) => t[0] === "status")
            if (statusTag?.[1] === "error") {
              clearTimeout(timer)
              reject(
                new SovereignComputeError({
                  jobId: jobEventId,
                  message: statusTag[2] ?? "NIP-90 DVM reported error"
                })
              )
              return
            }
            if (statusTag?.[1] === "payment-required" && !paid) {
              paid = true
              void (async () => {
                try {
                  const amountTag = ev.tags.find((t) => t[0] === "amount")
                  const amountMsat = Number(amountTag?.[1] ?? "0")
                  const priceSats = Math.ceil(amountMsat / 1000)
                  const destination = amountTag?.[2] ?? ""
                  if (priceSats <= 0 || !destination) {
                    throw new Error("Malformed NIP-90 payment-required amount tag")
                  }
                  const changeSats = treasuryStmt.balanceSats - priceSats - feeSats
                  if (changeSats < 0) {
                    throw new Error(
                      `Insufficient sovereign wallet balance (${treasuryStmt.balanceSats} sats) for ${priceSats}+${feeSats} sats`
                    )
                  }
                  const purchaseId = `pur-${jobEventId.slice(0, 16)}`
                  const spendIntent: SovereignTaprootSpendIntent = {
                    purchaseId,
                    prevUtxoId: treasuryStmt.currentUtxoId,
                    inputBalanceSats: treasuryStmt.balanceSats,
                    destination,
                    amountSats: priceSats,
                    feeSats,
                    changeTaprootAddress: profile.taprootAddress,
                    changeSats,
                    reason: "nip90_inference",
                    dvmJobEventId: jobEventId
                  }
                  const sighashHex = computeSovereignTaprootSighash(spendIntent)

                  // Request 2-of-3 FROST BIP-341 Taproot co-signature + #authority treasury check from Share 2
                  const spendOutcome = await runnerNode!.thresholdSignDigest({
                    msg32Hex: sighashHex,
                    peerIndices: [policyIndex],
                    taprootTweaked: true,
                    context: {
                      kind: "taproot_spend",
                      spendRequest: {
                        purchaseId,
                        destination,
                        amountSats: priceSats,
                        feeSats,
                        reason: "nip90_inference",
                        dvmJobEventId: jobEventId
                      }
                    },
                    timeoutMs
                  })

                  const receiptJson = spendOutcome.treasuryReceiptsJson[0]
                  if (!receiptJson) {
                    throw new Error("Policy signer did not return signed treasury receipt")
                  }
                  const policyReceiptEvent = JSON.parse(receiptJson) as SignedNostrEvent
                  const parsedReceipt = JSON.parse(
                    policyReceiptEvent.content
                  ) as SovereignTreasuryReceiptV2
                  spentSats = priceSats
                  remainingBalanceSats = parsedReceipt.remainingBalanceSats
                  taprootSpendSighashHex = sighashHex
                  taprootSig64Hex = spendOutcome.sig64Hex
                  realPaymentId = parsedReceipt.realPaymentId
                  realBitcoinMoved = parsedReceipt.realBitcoinMoved

                  const proofPayload: SovereignPaymentProofPayload = {
                    schema: "openagents.sovereign-nip90-payment.v1",
                    jobEventId,
                    taprootPubkeyHex: profile.taprootPubkeyHex,
                    spendIntent,
                    taprootSig64Hex,
                    policyReceiptEvent
                  }
                  const proofEv = await runnerNode!.thresholdSignNostrEvent(
                    {
                      created_at: Math.floor(Date.now() / 1000),
                      kind: SOV_KIND_PAYMENT_PROOF,
                      tags: [
                        ["p", ev.pubkey],
                        ["e", jobEventId]
                      ],
                      content: JSON.stringify(proofPayload)
                    },
                    [policyIndex],
                    timeoutMs
                  )
                  await relay.publishEvent(proofEv, timeoutMs)
                } catch (err) {
                  clearTimeout(timer)
                  reject(err instanceof Error ? err : new Error(String(err)))
                }
              })()
            }
            return
          }

          if (ev.kind === NIP90_KIND_TEXT_GEN_RES) {
            clearTimeout(timer)
            resolve(ev.content)
          }
        }
      )

      // Publish threshold-signed NIP-90 kind:5050 Job Request
      void (async () => {
        try {
          const tags: Array<Array<string>> = [
            ["i", prompt, "text"],
            ["bid", String(maxBidSats * 1000)],
            ["param", "max_tokens", "480"]
          ]
          if (opts.dvmPubkeyHex) {
            tags.push(["p", opts.dvmPubkeyHex])
          }
          const jobEv = await runnerNode!.thresholdSignNostrEvent(
            {
              created_at: Math.floor(Date.now() / 1000),
              kind: NIP90_KIND_TEXT_GEN_REQ,
              tags,
              content: ""
            },
            [policyIndex],
            timeoutMs
          )
          jobEventId = jobEv.id
          const pub = await relay.publishEvent(jobEv, timeoutMs)
          if (!pub.accepted) {
            clearTimeout(timer)
            reject(new Error(`Relay rejected NIP-90 job request: ${pub.message}`))
          }
        } catch (err) {
          clearTimeout(timer)
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      })()
    })

    const dvmResponseText = await completionPromise

    // 4. Threshold-sign public Nostr note (kind: 1) + verifiable Trajectory Session (kind: 38030)
    const nowAfterSec = Math.max(Math.floor(Date.now() / 1000), stateEv.created_at + 1)
    const replyTargetId =
      opts.replyToEventId ??
      (unreadMentions.length > 0 ? unreadMentions[unreadMentions.length - 1]!.id : undefined)
    const recipientPeers = Array.from(
      new Set([
        ...(opts.mentionPubkeysHex ?? []),
        ...unreadMentions.map((m) => m.pubkey)
      ])
    ).filter((pk) => pk !== agentPubkeyHex)

    const noteTags: Array<Array<string>> = [
      ["t", "sovereign-agent"],
      ["agent_name", profile.name],
      ["tick", String(nextTick)],
      ...(replyTargetId ? [["e", replyTargetId, opts.relayUrl, "reply"]] : []),
      ["e", jobEventId, "", "mention"],
      ...recipientPeers.map((pk) => ["p", pk])
    ]

    const noteEv = await runnerNode.thresholdSignNostrEvent(
      {
        created_at: nowAfterSec,
        kind: 1,
        tags: noteTags,
        content: dvmResponseText
      },
      [policyIndex],
      timeoutMs
    )
    await relay.publishEvent(noteEv, timeoutMs)

    const trajectoryDoc = {
      schema: "openagents.sovereign-trajectory.v1",
      tick: nextTick,
      promptSha256: bytesToHex(sha256Bytes(prompt)),
      jobEventId,
      noteEventId: noteEv.id,
      spentSats,
      feeSats,
      remainingBalanceSats,
      taprootSpendSighashHex,
      completedAtSec: nowAfterSec
    }
    const trajHash = bytesToHex(sha256Bytes(JSON.stringify(trajectoryDoc)))
    const trajEv = await runnerNode.thresholdSignNostrEvent(
      {
        created_at: nowAfterSec,
        kind: SOV_KIND_TRAJECTORY,
        tags: [
          ["d", `tick:${nextTick}`],
          ["trajectory_hash", trajHash],
          ["e", jobEventId],
          ["e", noteEv.id]
        ],
        content: JSON.stringify(trajectoryDoc)
      },
      [policyIndex],
      timeoutMs
    )
    await relay.publishEvent(trajEv, timeoutMs)

    // 5. Re-encrypt updated AgentState via 2-of-3 Bifrost ECDH and publish to relay
    const mergedInboxIds = Array.from(
      new Set([...seenInboxIds, ...unreadMentions.map((m) => m.id)])
    )
    const mergedDeliveryIds = Array.from(
      new Set([...seenDeliveryIds, ...unreadDeliveries.map((d) => d.ev.id)])
    )
    const nextState: SovereignAgentStatePayload = {
      schema: "openagents.sovereign-state.v1",
      goals: prevState.goals,
      memory: [
        ...prevState.memory,
        {
          tick: nextTick,
          summary: dvmResponseText.slice(0, 280),
          jobEventId,
          noteEventId: noteEv.id,
          spentSats: spentSats + feeSats,
          timestampSec: nowAfterSec
        }
      ],
      tickCount: nextTick,
      totalSpentSats: prevState.totalSpentSats + spentSats + feeSats,
      totalEarnedSats: (prevState.totalEarnedSats ?? 0) + earnedSatsThisTick,
      processedInboxIds: mergedInboxIds,
      processedDeliveryIds: mergedDeliveryIds,
      lastBalanceSats: remainingBalanceSats,
      lastUpdatedSec: nowAfterSec
    }
    const encryptedNextState = await runnerNode.thresholdEncryptNip44({
      peerPubkeyX32Hex: agentPubkeyHex,
      plaintext: JSON.stringify(nextState),
      peerIndices: [policyIndex],
      purpose: "agent_state",
      timeoutMs
    })
    const nextStateEv = await runnerNode.thresholdSignNostrEvent(
      {
        created_at: nowAfterSec,
        kind: SOV_KIND_STATE,
        tags: [
          ["d", "state"],
          ["encrypted", "nip44-frostr-v1"],
          ["state_version", String(nextTick)]
        ],
        content: encryptedNextState
      },
      [policyIndex],
      timeoutMs
    )
    await relay.publishEvent(nextStateEv, timeoutMs)

    return {
      agentName: profile.name,
      agentPubkeyHex,
      npub,
      tickNumber: nextTick,
      jobEventId,
      dvmResponseText,
      publishedNoteEventId: noteEv.id,
      trajectoryEventId: trajEv.id,
      updatedStateEventId: nextStateEv.id,
      spentSats,
      feeSats,
      ...(realPaymentId ? { realPaymentId } : {}),
      ...(realBitcoinMoved !== undefined ? { realBitcoinMoved } : {}),
      earnedSatsThisTick,
      inboxMessagesRead: unreadMentions.length,
      ...(replyTargetId ? { repliedToEventId: replyTargetId } : {}),
      remainingBalanceSats,
      taprootSpendSighashHex,
      taprootSig64Hex
    }
  } finally {
    dvmSub?.close()
    runnerNode?.stop()
    relay.close()
  }
}

/**
 * Guardian emergency action: revokes Runner Share 1 on the Policy Signer and executes
 * a 2-of-3 (`Share 3 Guardian + Share 2 Policy Signer`) BIP-341 Taproot recovery sweep
 * without needing the runner at all.
 */
export async function guardianRevokeRunnerAndSweep(opts: {
  readonly relayUrl: string
  readonly policySigner: PolicyTreasurySigner
  readonly guardianShareCredential: string
  readonly sweepToAddress: string
  readonly feeSats?: number
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly sweepId: string
  readonly sweptSats: number
  readonly feeSats: number
  readonly sweepSighashHex: string
  readonly taprootSig64Hex: string
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const feeSats = opts.feeSats ?? 10
  opts.policySigner.revokeShareIndex(0)

  const stmt = opts.policySigner.getStatement()
  const sweptSats = stmt.balanceSats - feeSats
  if (sweptSats <= 0) {
    throw new Error(`Remaining balance ${stmt.balanceSats} sats cannot cover sweep fee ${feeSats}`)
  }
  const sweepId = `sweep-${crypto.randomUUID().slice(0, 12)}`
  const sweepSighashHex = computeGuardianSweepSighash({
    sweepId,
    prevUtxoId: stmt.currentUtxoId,
    toAddress: opts.sweepToAddress,
    amountSats: sweptSats,
    feeSats
  })

  const guardianShare = decodeShareCredential(opts.guardianShareCredential)
  const guardianRelay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: guardianShare.transportSecretHex
  })
  const guardianNode = new BifrostNode({
    core,
    relay: guardianRelay,
    group: opts.policySigner.group,
    share: opts.guardianShareCredential
  })
  guardianNode.start()

  try {
    const out = await guardianNode.thresholdSignDigest({
      msg32Hex: sweepSighashHex,
      peerIndices: [opts.policySigner.share.index],
      taprootTweaked: true,
      context: {
        kind: "guardian_sweep",
        sweepRequest: {
          sweepId,
          toAddress: opts.sweepToAddress,
          amountSats: sweptSats,
          feeSats
        }
      }
    })
    if (!core.verifySchnorr(sweepSighashHex, stmt.taprootPubkeyHex, out.sig64Hex)) {
      throw new Error("Aggregated Guardian+Policy Taproot sweep signature failed verification")
    }
    return {
      sweepId,
      sweptSats,
      feeSats,
      sweepSighashHex,
      taprootSig64Hex: out.sig64Hex
    }
  } finally {
    guardianNode.stop()
    guardianRelay.close()
  }
}

/**
 * Proactively reshares an existing Sovereign Agent's 2-of-3 FROSTR keyset over the Nostr relay
 * (`#14727`) using any threshold quorum (e.g. Share 2 Policy + Share 3 Guardian), rotates the live
 * `PolicyTreasurySigner`, and publishes the updated `kind: 38000` `bfgroup1...` profile while
 * preserving the exact `npub` and `bc1p...` Taproot address.
 */
export async function rotateSovereignAgentKeyShares(opts: {
  readonly relayUrl: string
  readonly policySigner: PolicyTreasurySigner
  readonly coSignerShareCredential: string
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly agentPubkeyHex: string
  readonly taprootAddress: string
  readonly newGroupCredential: string
  readonly runnerShareCredential: string
  readonly policyShareCredential: string
  readonly guardianShareCredential: string
  readonly updatedProfileEventId: string
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const reshared = await runRelayProactiveReshare({
    relayUrl: opts.relayUrl,
    oldGroup: opts.policySigner.group,
    participatingOldShares: [opts.policySigner.share, opts.coSignerShareCredential],
    newThreshold: opts.policySigner.group.threshold,
    newTotalSigners: opts.policySigner.group.totalSigners,
    core
  })

  await opts.policySigner.rotateCredentials({
    relayUrl: opts.relayUrl,
    newGroup: reshared.newGroup,
    newPolicyShare: reshared.newShares[1]!
  })

  const runnerRelay = await NostrRelayClient.connect(opts.relayUrl, core, {
    authSecretHex: reshared.newShares[0]!.transportSecretHex
  })
  const runnerNode = new BifrostNode({
    core,
    relay: runnerRelay,
    group: reshared.newGroup,
    share: reshared.newShares[0]!
  })
  runnerNode.start()

  try {
    const prevProfiles = await runnerRelay.queryEvents([
      { authors: [reshared.newGroup.agentPubkeyHex], kinds: [SOV_KIND_PROFILE] }
    ])
    const prevProfEv = newestReplaceable(prevProfiles)
    if (!prevProfEv) {
      throw new Error("Missing prior Sovereign Agent profile on relay during reshare")
    }
    const prevPayload = JSON.parse(prevProfEv.content) as SovereignAgentProfilePayload
    const nextCreatedAt = Math.max(Math.floor(Date.now() / 1000), prevProfEv.created_at + 1)
    const nextPayload: SovereignAgentProfilePayload = {
      ...prevPayload,
      groupCredential: reshared.newGroupCredential
    }
    const nextProfEv = await runnerNode.thresholdSignNostrEvent(
      {
        created_at: nextCreatedAt,
        kind: SOV_KIND_PROFILE,
        tags: [
          ["d", "profile"],
          [
            "threshold",
            String(reshared.newGroup.threshold),
            String(reshared.newGroup.totalSigners)
          ],
          ["taproot", prevPayload.taprootAddress],
          ...(prevPayload.sparkAddress ? [["spark", prevPayload.sparkAddress]] : []),
          ["signer", reshared.newGroup.members[1]!.transportPubkeyHex, "policy_treasury"],
          ["signer", reshared.newGroup.members[2]!.transportPubkeyHex, "guardian"]
        ],
        content: JSON.stringify(nextPayload)
      },
      [1]
    )
    const pub = await runnerRelay.publishEvent(nextProfEv)
    if (!pub.accepted) {
      throw new Error(`Relay rejected reshared profile update: ${pub.message}`)
    }
    return {
      agentPubkeyHex: reshared.newGroup.agentPubkeyHex,
      taprootAddress: prevPayload.taprootAddress,
      newGroupCredential: reshared.newGroupCredential,
      runnerShareCredential: reshared.newShareCredentials[0]!,
      policyShareCredential: reshared.newShareCredentials[1]!,
      guardianShareCredential: reshared.newShareCredentials[2]!,
      updatedProfileEventId: nextProfEv.id
    }
  } finally {
    runnerNode.stop()
    runnerRelay.close()
  }
}
