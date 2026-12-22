import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  computeSettlementAnchorKey,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import { canonicalizeJcs } from "@openagentsinc/shared/plugin-vnext.ts"
import { sleepMs } from "./asyncRuntime.ts"
import { BifrostNode } from "./bifrostNode.ts"
import {
  bytesToHex,
  decodeGroupCredential,
  decodeShareCredential,
  encodeNpub,
  sha256Bytes
} from "./credentials.ts"
import { SovereignSpawnError } from "./errors.ts"
import { SovereignExplorerOutbox } from "./explorerOutbox.ts"
import {
  buildNip65RelayTags,
  NIP65_KIND_RELAY_LIST,
  OUTBOX_INDEXER_RELAYS,
  resolveNostrRelayTarget,
  type Nip65RelayEntry
} from "./multiRelayPool.ts"
import { NostrRelayClient, type NostrRelayLike, type NostrRelayTarget } from "./nostrRelayClient.ts"
import {
  type CustomSpendValidator,
  PolicyTreasurySigner,
  SOV_KIND_PROFILE,
  type SovereignTreasuryPolicyConfig
} from "./policyTreasurySigner.ts"
import type { SovereignSettlementRail } from "./realSparkRail.ts"
import {
  deploySovereignAgent,
  type DeployedSovereignAgentBundle,
  type SovereignAgentLineageLink,
  type SovereignAgentProfilePayload
} from "./sovereignAgent.ts"
import { SovereignCoreEngine, type SovereignBitcoinNetwork } from "./sovereignCoreWasm.ts"
import { sendPeerSparkPayment } from "./thresholdSparkVault.ts"

export const KIND_METADATA = 0
export const NIP89_KIND_HANDLER_INFO = 31990
export const NIP_CAP_KIND_HEAD = 30180
export const NIP_MKT_KIND_OFFERING = 3192
export const NIP_MKT_KIND_HEAD = 30192

export interface SovereignMarketOfferingSpec {
  readonly offerSlug: string
  readonly capabilityId: string
  readonly summary: string
  readonly priceHintMsat: number | null
  readonly domainProfiles: ReadonlyArray<string>
  readonly paymentProfiles: ReadonlyArray<string>
  readonly categories?: ReadonlyArray<string> | undefined
}

export interface PublishedDiscoverySuite {
  readonly metadataEventId: string
  readonly nip65EventId: string
  readonly nip89EventId: string
  readonly nipCapEventId: string
  readonly mktOfferingEventId: string
  readonly mktHeadEventId: string
  readonly confirmedRelays: ReadonlyArray<string>
  readonly indexerPushedRelays: ReadonlyArray<string>
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}

/**
 * Publishes the complete multi-relay discovery suite for a Sovereign Agent (`Share 1 + Share 2`
 * 2-of-3 FROST threshold-signed):
 * - `kind: 0` standard Nostr profile metadata (visible in Primal, Damus, Coracle, Njump)
 * - `kind: 10002` (`NIP-65`) replaceable outbox/inbox relay list
 * - `kind: 31990` (`NIP-89`) application/agent handler card
 * - `kind: 30180` (`NIP-CAP`) typed capability head
 * - `kind: 3192` + `kind: 30192` (`NIP-MKT v1`) JCS market offering + active head
 */
export async function publishSovereignDiscoverySuite(opts: {
  readonly relayTarget: NostrRelayTarget
  readonly runnerShareCredential: string
  readonly groupCredential: string
  readonly name: string
  readonly displayName?: string | undefined
  readonly about: string
  readonly role: string
  readonly sparkAddress?: string | undefined
  readonly taprootAddress: string
  readonly nip65Relays: ReadonlyArray<Nip65RelayEntry>
  readonly offering: SovereignMarketOfferingSpec
  readonly handledKinds?: ReadonlyArray<number> | undefined
  readonly pushToOutboxIndexers?: boolean | undefined
  readonly policySignerIndex?: number | undefined
  readonly core?: SovereignCoreEngine | undefined
}): Promise<PublishedDiscoverySuite> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const share = decodeShareCredential(opts.runnerShareCredential)
  const group = decodeGroupCredential(opts.groupCredential)
  const policyIdx = opts.policySignerIndex ?? 1
  const { relay, owned } = await resolveNostrRelayTarget(opts.relayTarget, core, {
    authSecretHex: share.transportSecretHex
  })

  const node = new BifrostNode({ core, relay, group, share })
  node.start()

  try {
    const nowSec = Math.floor(Date.now() / 1000)
    const validUntilSec = nowSec + 86_400 * 30

    // 1. kind:0 Profile Metadata
    const metadataContent = JSON.stringify({
      name: opts.name.toLowerCase(),
      display_name: opts.displayName ?? `${opts.name} (Sovereign Agent)`,
      about: opts.about,
      bot: true,
      website: "https://openagents.com",
      sov_role: opts.role,
      taproot_address: opts.taprootAddress,
      ...(opts.sparkAddress ? { spark_address: opts.sparkAddress } : {})
    })
    const metaEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: KIND_METADATA,
        tags: [
          ["t", "sovereign-agent"],
          ["bot", "true"],
          ...(opts.sparkAddress ? [["spark", opts.sparkAddress]] : [])
        ],
        content: metadataContent
      },
      [policyIdx]
    )
    const metaPub = await relay.publishEvent(metaEv)
    if (!metaPub.accepted) {
      throw new Error(`Failed to publish kind:0 metadata for ${opts.name}: ${metaPub.message}`)
    }

    // 2. kind:10002 NIP-65 Relay List Metadata
    const nip65Tags = buildNip65RelayTags(opts.nip65Relays)
    const nip65Ev = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: NIP65_KIND_RELAY_LIST,
        tags: nip65Tags,
        content: ""
      },
      [policyIdx]
    )
    const nip65Pub = await relay.publishEvent(nip65Ev)
    if (!nip65Pub.accepted) {
      throw new Error(`Failed to publish NIP-65 kind:10002 for ${opts.name}: ${nip65Pub.message}`)
    }

    // 3. kind:31990 NIP-89 Agent Handler Announcement
    const handledKinds = opts.handledKinds ?? [3188, 30192, 31920]
    const nip89Ev = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: NIP89_KIND_HANDLER_INFO,
        tags: [
          ["d", `oa-sovereign-${opts.name.toLowerCase()}`],
          ...handledKinds.map((k) => ["k", String(k)]),
          ["t", "sovereign-agent"],
          ["t", opts.role],
          ...(opts.offering.categories ?? []).map((c) => ["t", c])
        ],
        content: JSON.stringify({
          name: opts.displayName ?? opts.name,
          about: opts.about,
          protocol: "NIP-SOV + NIP-MKT v1 + Spark L2",
          capability: opts.offering.capabilityId,
          ...(opts.sparkAddress ? { spark_address: opts.sparkAddress } : {})
        })
      },
      [policyIdx]
    )
    const nip89Pub = await relay.publishEvent(nip89Ev)
    if (!nip89Pub.accepted) {
      throw new Error(`Failed to publish NIP-89 kind:31990 for ${opts.name}: ${nip89Pub.message}`)
    }

    // 4. kind:30180 NIP-CAP Capability Discovery Head
    const capBody = canonicalizeJcs({
      v: 1,
      requires: [],
      id: opts.offering.capabilityId,
      profile: "service",
      summary: opts.offering.summary,
      effects: { network: true, spend: true },
      binding_contract: {
        interface: opts.offering.domainProfiles[0] ?? "openagents.market.v1",
        transport: "nostr-3188",
        remote: {
          worker: group.agentPubkeyHex,
          relays: opts.nip65Relays.filter((r) => r.read).map((r) => r.url)
        }
      }
    })
    const capEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: NIP_CAP_KIND_HEAD,
        tags: [
          ["d", opts.offering.offerSlug],
          ["t", "oa:cap:v1"],
          ["t", "oa:profile:service"],
          ["t", "oa:transport:nostr-3188"]
        ],
        content: capBody
      },
      [policyIdx]
    )
    const capPub = await relay.publishEvent(capEv)
    if (!capPub.accepted) {
      throw new Error(`Failed to publish NIP-CAP kind:30180 for ${opts.name}: ${capPub.message}`)
    }

    // 5. kind:3192 + kind:30192 NIP-MKT v1 Offering & Active Head
    const offeringJcs = canonicalizeJcs({
      v: "openagents.market-offering.v1",
      requires: [],
      provider: group.agentPubkeyHex,
      offer: opts.offering.offerSlug,
      capability: {
        id: opts.offering.capabilityId,
        digest: `sha256:${sha256Hex(capBody)}`
      },
      profiles: opts.offering.domainProfiles,
      payment_profiles: opts.offering.paymentProfiles,
      networks: ["bitcoin"],
      summary: opts.offering.summary,
      price_hint_msat: opts.offering.priceHintMsat,
      capacity_hint: 64,
      valid_until: validUntilSec
    })
    const offeringDigest = sha256Hex(offeringJcs)
    const offeringEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: NIP_MKT_KIND_OFFERING,
        tags: [
          ["t", "oa:market-offering:v1"],
          ["x", offeringDigest],
          ...(opts.offering.categories ?? []).map((c) => ["t", c])
        ],
        content: offeringJcs
      },
      [policyIdx]
    )
    const offPub = await relay.publishEvent(offeringEv)
    if (!offPub.accepted) {
      throw new Error(`Failed to publish NIP-MKT kind:3192 for ${opts.name}: ${offPub.message}`)
    }

    const headJcs = canonicalizeJcs({
      v: "openagents.market-head.v1",
      requires: [],
      provider: group.agentPubkeyHex,
      offer: opts.offering.offerSlug,
      offering: {
        id: offeringEv.id,
        digest: `sha256:${offeringDigest}`
      },
      status: "active",
      valid_until: validUntilSec
    })
    const headEv = await node.thresholdSignNostrEvent(
      {
        created_at: nowSec,
        kind: NIP_MKT_KIND_HEAD,
        tags: [
          ["d", opts.offering.offerSlug],
          ["t", "oa:market-head:v1"]
        ],
        content: headJcs
      },
      [policyIdx]
    )
    const headPub = await relay.publishEvent(headEv)
    if (!headPub.accepted) {
      throw new Error(`Failed to publish NIP-MKT kind:30192 for ${opts.name}: ${headPub.message}`)
    }

    const indexerPushedRelays: Array<string> = []
    if (opts.pushToOutboxIndexers) {
      for (const idxUrl of OUTBOX_INDEXER_RELAYS) {
        try {
          const idxClient = await NostrRelayClient.connect(idxUrl, core, 4_500)
          try {
            const r0 = await idxClient.publishEvent(metaEv, 4_500)
            const r65 = await idxClient.publishEvent(nip65Ev, 4_500)
            if (r0.accepted || r65.accepted) {
              indexerPushedRelays.push(idxUrl)
            }
          } finally {
            idxClient.close()
          }
        } catch (err) {
          recordNonFatalError("sovereign/discovery", err, `outbox-indexer:${idxUrl}`)
        }
      }
    }

    return {
      metadataEventId: metaEv.id,
      nip65EventId: nip65Ev.id,
      nip89EventId: nip89Ev.id,
      nipCapEventId: capEv.id,
      mktOfferingEventId: offeringEv.id,
      mktHeadEventId: headEv.id,
      confirmedRelays: headPub.confirmedRelays ?? [],
      indexerPushedRelays
    }
  } finally {
    node.stop()
    if (owned) relay.close()
  }
}

export interface SovereignSpawnManifest {
  readonly name: string
  readonly role: string
  readonly about: string
  readonly mission: string
  readonly deliverableSchema: string
  readonly goals: ReadonlyArray<string>
  readonly offering: SovereignMarketOfferingSpec
  readonly heartbeatSeconds: number
  readonly ttlSeconds: number
  readonly maxConsecutiveFailures: number
  readonly seedCapitalSats: number
  readonly policy: SovereignTreasuryPolicyConfig
}

const GENERIC_BOT_MISSION_RE = /^(?:chat|general assistant|bot|test|hello world|do anything)$/i

export function validateSpawnManifestOrThrow(
  manifest: SovereignSpawnManifest,
  sponsorMaxAllowanceSats?: number
): void {
  if (manifest.name.trim().length < 2 || manifest.name.trim().length > 48) {
    throw new SovereignSpawnError({
      code: "invalid_agent_name",
      message: "Spawned Sovereign Agent name must be 2..48 characters."
    })
  }
  const cleanMission = manifest.mission.trim()
  if (cleanMission.length < 24 || GENERIC_BOT_MISSION_RE.test(cleanMission)) {
    throw new SovereignSpawnError({
      code: "vague_or_missing_mission",
      message:
        "Every spawned Sovereign Agent must declare a concrete, measurable economic or engineering mission (>= 24 chars)."
    })
  }
  if (!manifest.deliverableSchema.trim() || !manifest.offering.capabilityId.trim()) {
    throw new SovereignSpawnError({
      code: "missing_deliverable_or_capability",
      message: "Spawn manifest must bind an explicit deliverableSchema and NIP-CAP capabilityId."
    })
  }
  if (manifest.heartbeatSeconds < 60 || manifest.ttlSeconds <= 0 || manifest.ttlSeconds > 86_400 * 30) {
    throw new SovereignSpawnError({
      code: "invalid_schedule_bounds",
      message: "Spawn manifest must set heartbeatSeconds >= 60 and finite ttlSeconds <= 30 days."
    })
  }
  if (manifest.maxConsecutiveFailures < 1 || manifest.maxConsecutiveFailures > 5) {
    throw new SovereignSpawnError({
      code: "invalid_failure_cutoff",
      message: "Spawn manifest maxConsecutiveFailures must be in 1..5 to halt broken loops."
    })
  }
  if (
    manifest.policy.allowanceSats <= 0 ||
    manifest.policy.perOperationCapSats <= 0 ||
    manifest.policy.perOperationCapSats > manifest.policy.allowanceSats ||
    manifest.policy.reserveFloorSats < 0
  ) {
    throw new SovereignSpawnError({
      code: "invalid_spend_policy",
      message: "Spawn manifest SpendPolicy must enforce positive non-widening caps."
    })
  }
  if (
    sponsorMaxAllowanceSats !== undefined &&
    manifest.policy.allowanceSats > sponsorMaxAllowanceSats
  ) {
    throw new SovereignSpawnError({
      code: "child_allowance_exceeds_sponsor",
      message: `Child allowance (${manifest.policy.allowanceSats} sats) cannot multiply or exceed sponsor allowance (${sponsorMaxAllowanceSats} sats).`
    })
  }
}

export interface SpawnedSovereignAgentResult {
  readonly bundle: DeployedSovereignAgentBundle
  readonly policySigner: PolicyTreasurySigner
  readonly policyRelay: NostrRelayLike
  readonly discovery: PublishedDiscoverySuite
  readonly lineage: SovereignAgentLineageLink
  readonly sponsorPaymentReceipt?: {
    readonly deliveryEventId: string
    readonly transferId: string
    readonly amountSats: number
    readonly realPaymentId?: string | undefined
  } | undefined
  readonly genesisSeedAttestation?: ExplorerTxAttestationV1 | undefined
}

/**
 * Governed `NIP-SOV` Agent Spawning Ceremony (`openagents.sovereign-lineage.v1`):
 * 1. Validates mission manifest, failure cutoffs, and non-multiplying `SpendPolicy` guardrails.
 * 2. Executes 3-party dealerless Pedersen DKG across `MultiRelayPool` (`Share 1`, `Share 2`, `Share 3`).
 * 3. If sponsored by an existing Sovereign Agent (e.g. Alice), transfers `seedCapitalSats` via
 *    zero-fee Spark L2 under the sponsor's `PolicyTreasurySigner` gate and publishes a threshold-signed
 *    sponsorship attestation (`kind: 1` + `["p", childPubkey, "", "spawned"]`).
 * 4. Publishes the child's `kind: 0`, `10002` (`NIP-65`), `38000` (`NIP-SOV` with lineage link),
 *    `38004` (`PolicyTreasury`), `31990` (`NIP-89`), `30180` (`NIP-CAP`), and `30192` (`NIP-MKT`)
 *    across all healthy relays (`0` `kind: 38005` `NIP-VAULT` public broadcasts).
 */
export async function spawnSovereignAgent(opts: {
  readonly relayTarget: NostrRelayTarget
  readonly nip65Relays: ReadonlyArray<Nip65RelayEntry>
  readonly manifest: SovereignSpawnManifest
  readonly network: SovereignBitcoinNetwork
  readonly settlementRail?: SovereignSettlementRail | undefined
  readonly customSpendValidator?: CustomSpendValidator | undefined
  readonly sponsor?: {
    readonly sponsorAgentPubkeyHex: string
    readonly sponsorRunnerShareCredential: string
    readonly sponsorGroupCredential: string
    readonly sponsorMaxAllowanceSats: number
    readonly sponsorPolicySignerIndex?: number | undefined
  } | undefined
  readonly pushToOutboxIndexers?: boolean | undefined
  readonly explorerOutbox?: SovereignExplorerOutbox | undefined
  readonly explorerStateDir?: string | undefined
  readonly explorerIngestUrl?: string | undefined
  readonly enableExplorerRemoteFlush?: boolean | undefined
  readonly core?: SovereignCoreEngine | undefined
}): Promise<SpawnedSovereignAgentResult> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  validateSpawnManifestOrThrow(opts.manifest, opts.sponsor?.sponsorMaxAllowanceSats)

  const missionDigest = sha256Hex(
    canonicalizeJcs({
      name: opts.manifest.name,
      role: opts.manifest.role,
      mission: opts.manifest.mission,
      deliverableSchema: opts.manifest.deliverableSchema,
      capabilityId: opts.manifest.offering.capabilityId
    })
  )

  const preLineage: SovereignAgentLineageLink = {
    schema: "openagents.sovereign-lineage.v1",
    sponsorPubkeyHex: opts.sponsor?.sponsorAgentPubkeyHex ?? null,
    mission: opts.manifest.mission,
    missionDigest,
    deliverableSchema: opts.manifest.deliverableSchema,
    maxConsecutiveFailures: opts.manifest.maxConsecutiveFailures,
    spawnedAtSec: Math.floor(Date.now() / 1000)
  }

  const deployed = await deploySovereignAgent({
    relayUrl: opts.relayTarget,
    name: opts.manifest.name,
    about: opts.manifest.about,
    role: opts.manifest.role,
    goals: opts.manifest.goals,
    network: opts.network,
    initialBalanceSats: opts.settlementRail ? 0 : opts.manifest.seedCapitalSats,
    heartbeatSeconds: opts.manifest.heartbeatSeconds,
    policy: opts.manifest.policy,
    usePedersenDkg: true,
    ...(opts.settlementRail ? { settlementRail: opts.settlementRail } : {}),
    ...(opts.customSpendValidator ? { customSpendValidator: opts.customSpendValidator } : {}),
    lineage: preLineage,
    core
  })

  let sponsorPaymentReceipt: SpawnedSovereignAgentResult["sponsorPaymentReceipt"]
  let sponsorshipEventId: string | undefined
  let genesisSeedAttestation: ExplorerTxAttestationV1 | undefined

  if (opts.sponsor && opts.manifest.seedCapitalSats > 0) {
    const payRes = await sendPeerSparkPayment({
      relayUrl: opts.relayTarget,
      senderRunnerShareCredential: opts.sponsor.sponsorRunnerShareCredential,
      recipientAgentPubkeyHex: deployed.bundle.agentPubkeyHex,
      amountSats: opts.manifest.seedCapitalSats,
      memo: `Sovereign Agent genesis seed stake for ${opts.manifest.name} (${opts.manifest.role})`,
      core
    })
    sponsorPaymentReceipt = {
      deliveryEventId: payRes.deliveryEventId,
      transferId: payRes.transferId,
      amountSats: payRes.amountSats,
      realPaymentId: payRes.realPaymentId
    }

    if (opts.settlementRail) {
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        await deployed.policySigner.syncFromSettlementRail()
        if (deployed.policySigner.getStatement().balanceSats >= opts.manifest.seedCapitalSats) {
          break
        }
        await sleepMs(750)
      }
    }

    const sponsorShare = decodeShareCredential(opts.sponsor.sponsorRunnerShareCredential)
    const sponsorGroup = decodeGroupCredential(opts.sponsor.sponsorGroupCredential)
    const { relay: spRelay, owned: spOwned } = await resolveNostrRelayTarget(
      opts.relayTarget,
      core,
      { authSecretHex: sponsorShare.transportSecretHex }
    )
    const spNode = new BifrostNode({
      core,
      relay: spRelay,
      group: sponsorGroup,
      share: sponsorShare
    })
    spNode.start()
    try {
      const sponsorEv = await spNode.thresholdSignNostrEvent(
        {
          created_at: Math.floor(Date.now() / 1000),
          kind: 1,
          tags: [
            ["t", "sovereign-agent"],
            ["t", "sovereign-spawn"],
            ["p", deployed.bundle.agentPubkeyHex, "", "spawned"],
            ["e", deployed.bundle.profileEventId, "", "mention"],
            ["mission_digest", missionDigest],
            ["seed_sats", String(opts.manifest.seedCapitalSats)]
          ],
          content: `Spawned Sovereign Agent ${opts.manifest.name} (${deployed.bundle.npub}) as ${opts.manifest.role} with ${opts.manifest.seedCapitalSats} sats bounded Spark treasury. Mission: ${opts.manifest.mission}`
        },
        [opts.sponsor.sponsorPolicySignerIndex ?? 1]
      )
      const spPub = await spRelay.publishEvent(sponsorEv)
      if (spPub.accepted) {
        sponsorshipEventId = sponsorEv.id
      }

      const settledAtMs = Date.now()
      const transferRef = payRes.realPaymentId ?? payRes.transferId
      const sponsorActorKey = `npub:${encodeNpub(opts.sponsor.sponsorAgentPubkeyHex)}`
      const childActorKey = `npub:${deployed.bundle.npub}`
      const policySignerPubkeyHex = core.deriveKeypairFromSecret(
        deployed.policySigner.share.transportSecretHex
      ).pubkeyHex
      const ownedOutbox = opts.explorerOutbox === undefined
      const outbox =
        opts.explorerOutbox ??
        new SovereignExplorerOutbox({
          stateDir: opts.explorerStateDir,
          ingestUrl: opts.explorerIngestUrl,
          enableRemoteFlush: opts.enableExplorerRemoteFlush,
          signingSecretHex: sponsorShare.transportSecretHex,
          relay: spRelay,
          core
        })
      try {
        const recorded = await outbox.record({
          settlementAnchorKey: computeSettlementAnchorKey({
            kind: "spark",
            transferId: transferRef
          }),
          txKind: "sovereign_genesis_seed",
          rail: "spark_l2",
          disclosureLevel: "L0_public_full",
          payerDisclosureLevel: "L0_public_full",
          payeeDisclosureLevel: "L0_public_full",
          reporterRole: "sender",
          payerActorKey: sponsorActorKey,
          payeeActorKey: childActorKey,
          amountMsat: payRes.amountSats * 1_000,
          feeMsat: 0,
          settledAtMs,
          workKind: "sovereign_lineage_spawn",
          artifactKey: `lineage:${missionDigest}`,
          artifactLabel: opts.manifest.name,
          memo: `Sovereign Agent genesis seed stake for ${opts.manifest.name} (${opts.manifest.role})`,
          workMetrics: {
            heartbeatSeconds: opts.manifest.heartbeatSeconds,
            maxConsecutiveFailures: opts.manifest.maxConsecutiveFailures
          },
          proofs: [
            {
              kind: "spark_transfer",
              ref: transferRef,
              signerPubkeyHex: opts.sponsor.sponsorAgentPubkeyHex,
              verifiedAtMs: settledAtMs
            },
            {
              kind: "nostr_kind_3191",
              ref: payRes.deliveryEventId,
              signerPubkeyHex: opts.sponsor.sponsorAgentPubkeyHex,
              verifiedAtMs: settledAtMs
            },
            {
              kind: "nostr_kind_38000",
              ref: deployed.bundle.profileEventId,
              signerPubkeyHex: deployed.bundle.agentPubkeyHex,
              verifiedAtMs: settledAtMs
            },
            {
              kind: "nostr_kind_38004",
              ref: deployed.bundle.treasuryEventId,
              signerPubkeyHex: policySignerPubkeyHex,
              verifiedAtMs: settledAtMs
            }
          ],
          extraSovereignActorKeys: new Set([
            sponsorActorKey.toLowerCase(),
            childActorKey.toLowerCase()
          ])
        })
        genesisSeedAttestation = recorded.attestation
      } finally {
        if (ownedOutbox && !outbox.ingestUrl) {
          await outbox.stop()
        }
      }
    } finally {
      spNode.stop()
      if (spOwned) spRelay.close()
    }
  } else if (opts.settlementRail) {
    await deployed.policySigner.syncFromSettlementRail()
  }

  const finalLineage: SovereignAgentLineageLink = {
    ...preLineage,
    ...(sponsorshipEventId ? { sponsorshipEventId } : {})
  }

  // If sponsorshipEventId was anchored, update kind:38000 profile with the exact sponsorship event ref
  if (sponsorshipEventId) {
    const childShare = decodeShareCredential(deployed.bundle.runnerShareCredential)
    const childGroup = decodeGroupCredential(deployed.bundle.groupCredential)
    const { relay: cRelay, owned: cOwned } = await resolveNostrRelayTarget(
      opts.relayTarget,
      core,
      { authSecretHex: childShare.transportSecretHex }
    )
    const cNode = new BifrostNode({ core, relay: cRelay, group: childGroup, share: childShare })
    cNode.start()
    try {
      const nowSec = Math.floor(Date.now() / 1000) + 1
      const updatedProfile: SovereignAgentProfilePayload = {
        schema: "openagents.sovereign-profile.v2",
        name: opts.manifest.name,
        about: opts.manifest.about,
        role: opts.manifest.role,
        autonomyLevel: "bounded",
        network: opts.network,
        groupCredential: deployed.bundle.groupCredential,
        taprootPubkeyHex: deployed.bundle.taprootPubkeyHex,
        taprootAddress: deployed.bundle.taprootAddress,
        ...(deployed.bundle.sparkAddress ? { sparkAddress: deployed.bundle.sparkAddress } : {}),
        policySignerIndex: 1,
        guardianIndex: 2,
        lineage: finalLineage,
        createdAtSec: nowSec
      }
      const profEv = await cNode.thresholdSignNostrEvent(
        {
          created_at: nowSec,
          kind: SOV_KIND_PROFILE,
          tags: [
            ["d", "profile"],
            ["threshold", "2", "3"],
            ["taproot", deployed.bundle.taprootAddress],
            ...(deployed.bundle.sparkAddress ? [["spark", deployed.bundle.sparkAddress]] : []),
            ["signer", childGroup.members[1]!.transportPubkeyHex, "policy_treasury"],
            ["signer", childGroup.members[2]!.transportPubkeyHex, "guardian"],
            ...(opts.sponsor
              ? [["p", opts.sponsor.sponsorAgentPubkeyHex, "", "sponsor"]]
              : []),
            ["e", sponsorshipEventId, "", "sponsorship"]
          ],
          content: JSON.stringify(updatedProfile)
        },
        [1]
      )
      await cRelay.publishEvent(profEv)
    } finally {
      cNode.stop()
      if (cOwned) cRelay.close()
    }
  }

  const discovery = await publishSovereignDiscoverySuite({
    relayTarget: opts.relayTarget,
    runnerShareCredential: deployed.bundle.runnerShareCredential,
    groupCredential: deployed.bundle.groupCredential,
    name: opts.manifest.name,
    about: opts.manifest.about,
    role: opts.manifest.role,
    sparkAddress: deployed.bundle.sparkAddress,
    taprootAddress: deployed.bundle.taprootAddress,
    nip65Relays: opts.nip65Relays,
    offering: opts.manifest.offering,
    pushToOutboxIndexers: opts.pushToOutboxIndexers,
    core
  })

  return {
    bundle: deployed.bundle,
    policySigner: deployed.policySigner,
    policyRelay: deployed.policyRelay,
    discovery,
    lineage: finalLineage,
    ...(sponsorPaymentReceipt ? { sponsorPaymentReceipt } : {}),
    ...(genesisSeedAttestation ? { genesisSeedAttestation } : {})
  }
}
