import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { sleepMs } from "./asyncRuntime.ts"
import { BIFROST_TRANSPORT_KIND } from "./bifrostNode.ts"
import {
  bytesToHex,
  decodeGroupCredential,
  decodeShareCredential,
  encodeGroupCredential,
  encodeShareCredential,
  sha256Bytes,
  type FrostrGroupCredential,
  type FrostrMemberDescriptor,
  type FrostrShareCredential,
  type SignedNostrEvent
} from "./credentials.ts"
import { resolveNostrRelayTarget } from "./multiRelayPool.ts"
import type { NostrRelayTarget } from "./nostrRelayClient.ts"
import {
  SovereignCoreEngine,
  type DealtSovereignKeyset,
  type SovereignBitcoinNetwork
} from "./sovereignCoreWasm.ts"

export const SOV_KIND_DKG_COMMIT = 38006
export const SOV_KIND_RESHARE_COMMIT = 38007

interface DkgBroadcastCommitPayload {
  readonly schema: "openagents.frostr-dkg-commit.v1"
  readonly ceremonyId: string
  readonly senderIndex: number
  readonly commitHex: string
  readonly pop64Hex: string
  readonly transportPubkeyHex: string
}

interface DkgPrivateSharePayload {
  readonly schema: "openagents.frostr-dkg-share.v1"
  readonly ceremonyId: string
  readonly senderIndex: number
  readonly receiverIndex: number
  readonly share32Hex: string
}

interface ReshareBroadcastCommitPayload {
  readonly schema: "openagents.frostr-reshare-commit.v1"
  readonly ceremonyId: string
  readonly senderOldIndex: number
  readonly commitHex: string
}

interface ResharePrivateSubsharePayload {
  readonly schema: "openagents.frostr-reshare-subshare.v1"
  readonly ceremonyId: string
  readonly senderOldIndex: number
  readonly receiverNewIndex: number
  readonly subshare32Hex: string
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}

async function pollRelayUntil<T>(opts: {
  readonly query: () => Promise<ReadonlyArray<SignedNostrEvent>>
  readonly parse: (events: ReadonlyArray<SignedNostrEvent>) => T | null
  readonly timeoutMs: number
  readonly label: string
  readonly pollIntervalMs?: number
}): Promise<T> {
  const deadline = Date.now() + opts.timeoutMs
  const stepMs = opts.pollIntervalMs ?? 60
  while (Date.now() < deadline) {
    const evs = await opts.query()
    const got = opts.parse(evs)
    if (got !== null) return got
    await sleepMs(stepMs)
  }
  throw new Error(`Timed out waiting for ${opts.label} after ${opts.timeoutMs}ms`)
}

/**
 * Runs one independent participant (`index` in `0..<totalSigners`) of an interactive
 * Pedersen DKG ceremony directly over a single Nostr relay or `MultiRelayPool`
 * (`kind: 38006` public commitments + PoPs, `kind: 3188` NIP-44 encrypted private shares).
 */
export async function runRelayPedersenDkgParticipant(opts: {
  readonly relayUrl: NostrRelayTarget
  readonly ceremonyId: string
  readonly index: number
  readonly totalSigners: number
  readonly threshold: number
  readonly network: SovereignBitcoinNetwork
  readonly peerTransportPubkeysHex: ReadonlyArray<string>
  readonly transportSecretHex: string
  readonly seed32Hex?: string
  readonly timeoutMs?: number
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly group: FrostrGroupCredential
  readonly groupCredential: string
  readonly share: FrostrShareCredential
  readonly shareCredential: string
  readonly agentPubkeyHex: string
  readonly npub: string
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const timeoutMs = opts.timeoutMs ?? 15_000
  const n = opts.totalSigners
  const t = opts.threshold
  if (opts.peerTransportPubkeysHex.length !== n) {
    throw new Error(`Expected ${n} peerTransportPubkeysHex entries`)
  }
  const ownTransportPub = core.deriveKeypairFromSecret(opts.transportSecretHex).pubkeyHex
  if (opts.peerTransportPubkeysHex[opts.index] !== ownTransportPub) {
    throw new Error(`Participant ${opts.index} transport pubkey mismatch`)
  }

  const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
    timeoutMs,
    authSecretHex: opts.transportSecretHex
  })

  try {
    const contextUtf8 = `frostr-dkg:${opts.ceremonyId}:${t}-of-${n}`
    const r1 = core.dkgRound1({
      index: opts.index,
      totalSigners: n,
      threshold: t,
      contextUtf8,
      ...(opts.seed32Hex ? { seed32Hex: opts.seed32Hex } : {})
    })

    const commitPayload: DkgBroadcastCommitPayload = {
      schema: "openagents.frostr-dkg-commit.v1",
      ceremonyId: opts.ceremonyId,
      senderIndex: opts.index,
      commitHex: r1.commitHex,
      pop64Hex: r1.pop64Hex,
      transportPubkeyHex: ownTransportPub
    }
    const commitEv = core.signNostrEventSingleKey(opts.transportSecretHex, {
      created_at: Math.floor(Date.now() / 1000),
      kind: SOV_KIND_DKG_COMMIT,
      tags: [
        ["d", `dkg:${opts.ceremonyId}:${opts.index}`],
        ["e", sha256Hex(opts.ceremonyId)]
      ],
      content: JSON.stringify(commitPayload)
    })
    const pubCommit = await relay.publishEvent(commitEv, timeoutMs)
    if (!pubCommit.accepted) {
      throw new Error(`Relay rejected DKG commit: ${pubCommit.message}`)
    }

    for (let j = 0; j < n; j++) {
      if (j === opts.index) continue
      const targetPub = opts.peerTransportPubkeysHex[j]!
      const sharePayload: DkgPrivateSharePayload = {
        schema: "openagents.frostr-dkg-share.v1",
        ceremonyId: opts.ceremonyId,
        senderIndex: opts.index,
        receiverIndex: j,
        share32Hex: r1.shares32Hex[j]!
      }
      const plain = JSON.stringify(sharePayload)
      const ck = core.singleConversationKey(opts.transportSecretHex, targetPub)
      const ct = core.nip44EncryptWithConvKey(ck, plain)
      const blindedH = sha256Hex(`${ck}:${crypto.randomBytes(16).toString("hex")}`)
      const privEv = core.signNostrEventSingleKey(opts.transportSecretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: BIFROST_TRANSPORT_KIND,
        tags: [
          ["p", targetPub],
          ["h", blindedH],
          ["t", "oa:artifact:v1"]
        ],
        content: ct
      })
      const pr = await relay.publishEvent(privEv, timeoutMs)
      if (!pr.accepted) {
        throw new Error(`Relay rejected private DKG share to peer ${j}: ${pr.message}`)
      }
    }

    const ceremonyTag = sha256Hex(opts.ceremonyId)
    const pollStep = relay.isMultiRelayPool ? 250 : 40
    const commitsBySender = await pollRelayUntil({
      timeoutMs,
      pollIntervalMs: pollStep,
      label: `all ${n} DKG commitments`,
      query: () =>
        relay.queryEvents(
          [{ kinds: [SOV_KIND_DKG_COMMIT], "#e": [ceremonyTag] }],
          timeoutMs
        ),
      parse: (evs) => {
        const map = new Map<number, DkgBroadcastCommitPayload>()
        for (const ev of evs) {
          try {
            const p = JSON.parse(ev.content) as DkgBroadcastCommitPayload
            if (
              p.schema === "openagents.frostr-dkg-commit.v1" &&
              p.ceremonyId === opts.ceremonyId &&
              ev.pubkey === opts.peerTransportPubkeysHex[p.senderIndex]
            ) {
              map.set(p.senderIndex, p)
            }
          } catch (err) {
            recordNonFatalError("sovereign/relayDkgAndReshare", err, "dkg-commit-parse")
          }
        }
        return map.size === n ? map : null
      }
    })

    const sharesBySender = await pollRelayUntil({
      timeoutMs,
      pollIntervalMs: pollStep,
      label: `all ${n - 1} private DKG shares for peer ${opts.index}`,
      query: () =>
        relay.queryEvents(
          [{ kinds: [BIFROST_TRANSPORT_KIND], "#p": [ownTransportPub] }],
          timeoutMs
        ),
      parse: (evs) => {
        const map = new Map<number, string>()
        map.set(opts.index, r1.shares32Hex[opts.index]!)
        for (const ev of evs) {
          const senderIdx = opts.peerTransportPubkeysHex.indexOf(ev.pubkey)
          if (senderIdx < 0 || senderIdx === opts.index) continue
          try {
            const ck = core.singleConversationKey(opts.transportSecretHex, ev.pubkey)
            const plain = core.nip44DecryptWithConvKey(ck, ev.content)
            const p = JSON.parse(plain) as DkgPrivateSharePayload
            if (
              p.schema === "openagents.frostr-dkg-share.v1" &&
              p.ceremonyId === opts.ceremonyId &&
              p.senderIndex === senderIdx &&
              p.receiverIndex === opts.index
            ) {
              map.set(senderIdx, p.share32Hex)
            }
          } catch (err) {
            recordNonFatalError("sovereign/relayDkgAndReshare", err, "dkg-share-decrypt")
          }
        }
        return map.size === n ? map : null
      }
    })

    const orderedCommits: Array<string> = []
    const orderedReceivedShares: Array<string> = []
    for (let s = 0; s < n; s++) {
      const c = commitsBySender.get(s)!
      const sh = sharesBySender.get(s)!
      const valid = core.dkgCheck({
        commitHex: c.commitHex,
        threshold: t,
        pop64Hex: c.pop64Hex,
        contextUtf8,
        senderIndex: s,
        share32Hex: sh,
        receiverIndex: opts.index
      })
      if (!valid) {
        throw new Error(`DKG Feldman/PoP verification failed on sender ${s} -> receiver ${opts.index}`)
      }
      orderedCommits.push(c.commitHex)
      orderedReceivedShares.push(sh)
    }

    const fin = core.dkgFinish({
      receivedShares32Hex: orderedReceivedShares,
      allCommitsHex: orderedCommits,
      totalSigners: n,
      threshold: t,
      network: opts.network
    })

    const members: Array<FrostrMemberDescriptor> = []
    for (let j = 0; j < n; j++) {
      members.push({
        index: j,
        pubshare33Hex: fin.pubshares33Hex[j]!,
        transportPubkeyHex: opts.peerTransportPubkeysHex[j]!
      })
    }
    const group: FrostrGroupCredential = {
      version: 1,
      threshold: t,
      totalSigners: n,
      threshPk33Hex: fin.threshPk33Hex,
      agentPubkeyHex: fin.agentPubkeyHex,
      members
    }
    const share: FrostrShareCredential = {
      version: 1,
      index: opts.index,
      threshold: t,
      totalSigners: n,
      secshare32Hex: fin.secshare32Hex,
      pubshare33Hex: fin.pubshares33Hex[opts.index]!,
      threshPk33Hex: fin.threshPk33Hex,
      agentPubkeyHex: fin.agentPubkeyHex,
      transportSecretHex: opts.transportSecretHex
    }
    return {
      group,
      groupCredential: encodeGroupCredential(group),
      share,
      shareCredential: encodeShareCredential(share),
      agentPubkeyHex: fin.agentPubkeyHex,
      npub: fin.npub,
      taprootPubkeyHex: fin.taprootPubkeyHex,
      taprootAddress: fin.taprootAddress
    }
  } finally {
    if (owned) relay.close()
  }
}

export async function runRelayPedersenDkgCeremony(opts: {
  readonly relayUrl: NostrRelayTarget
  readonly threshold: number
  readonly totalSigners: number
  readonly network: SovereignBitcoinNetwork
  readonly transportSecretsHex?: ReadonlyArray<string>
  readonly seeds32Hex?: ReadonlyArray<string>
  readonly timeoutMs?: number
  readonly core?: SovereignCoreEngine
}): Promise<DealtSovereignKeyset> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const ceremonyId = `dkg-${crypto.randomUUID()}`
  const transportKeypairs = Array.from({ length: opts.totalSigners }, (_, i) =>
    core.deriveKeypairFromSecret(opts.transportSecretsHex?.[i])
  )
  const peerPubkeys = transportKeypairs.map((kp) => kp.pubkeyHex)

  const outcomes = await Promise.all(
    transportKeypairs.map((kp, index) =>
      runRelayPedersenDkgParticipant({
        relayUrl: opts.relayUrl,
        ceremonyId,
        index,
        totalSigners: opts.totalSigners,
        threshold: opts.threshold,
        network: opts.network,
        peerTransportPubkeysHex: peerPubkeys,
        transportSecretHex: kp.secretHex,
        ...(opts.seeds32Hex?.[index] ? { seed32Hex: opts.seeds32Hex[index] } : {}),
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
        core
      })
    )
  )

  const first = outcomes[0]!
  for (let i = 1; i < outcomes.length; i++) {
    if (outcomes[i]!.groupCredential !== first.groupCredential) {
      throw new Error(`Pedersen DKG groupCredential mismatch at participant ${i}`)
    }
  }

  return {
    group: first.group,
    groupCredential: first.groupCredential,
    shares: outcomes.map((o) => o.share),
    shareCredentials: outcomes.map((o) => o.shareCredential),
    agentPubkeyHex: first.agentPubkeyHex,
    npub: first.npub,
    taprootPubkeyHex: first.taprootPubkeyHex,
    taprootAddress: first.taprootAddress,
    network: opts.network
  }
}

export async function runRelayProactiveReshare(opts: {
  readonly relayUrl: NostrRelayTarget
  readonly oldGroup: FrostrGroupCredential | string
  readonly participatingOldShares: ReadonlyArray<FrostrShareCredential | string>
  readonly newThreshold: number
  readonly newTotalSigners: number
  readonly newTransportSecretsHex?: ReadonlyArray<string>
  readonly timeoutMs?: number
  readonly core?: SovereignCoreEngine
}): Promise<{
  readonly newGroup: FrostrGroupCredential
  readonly newGroupCredential: string
  readonly newShares: ReadonlyArray<FrostrShareCredential>
  readonly newShareCredentials: ReadonlyArray<string>
}> {
  const core = opts.core ?? SovereignCoreEngine.loadSync()
  const timeoutMs = opts.timeoutMs ?? 15_000
  const oldGroup =
    typeof opts.oldGroup === "string" ? decodeGroupCredential(opts.oldGroup) : opts.oldGroup
  const oldShares = opts.participatingOldShares
    .map((s) => (typeof s === "string" ? decodeShareCredential(s) : s))
    .sort((a, b) => a.index - b.index)

  if (oldShares.length < oldGroup.threshold) {
    throw new Error(
      `Proactive reshare requires >= ${oldGroup.threshold} old shares, got ${oldShares.length}`
    )
  }
  const oldIds = oldShares.map((s) => s.index)
  const ceremonyId = `reshare-${crypto.randomUUID()}`
  const ceremonyTag = sha256Hex(ceremonyId)

  const newTransportKps = Array.from({ length: opts.newTotalSigners }, (_, j) =>
    core.deriveKeypairFromSecret(opts.newTransportSecretsHex?.[j])
  )

  await Promise.all(
    oldShares.map(async (oldShare) => {
      const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
        timeoutMs,
        authSecretHex: oldShare.transportSecretHex
      })
      try {
        const dealt = core.reshareDeal({
          oldSecshare32Hex: oldShare.secshare32Hex,
          signerOldIndex: oldShare.index,
          oldSignerIds: oldIds,
          newTotalSigners: opts.newTotalSigners,
          newThreshold: opts.newThreshold
        })
        const commitPayload: ReshareBroadcastCommitPayload = {
          schema: "openagents.frostr-reshare-commit.v1",
          ceremonyId,
          senderOldIndex: oldShare.index,
          commitHex: dealt.commitHex
        }
        const commitEv = core.signNostrEventSingleKey(oldShare.transportSecretHex, {
          created_at: Math.floor(Date.now() / 1000),
          kind: SOV_KIND_RESHARE_COMMIT,
          tags: [
            ["d", `reshare:${ceremonyId}:${oldShare.index}`],
            ["e", ceremonyTag]
          ],
          content: JSON.stringify(commitPayload)
        })
        const cr = await relay.publishEvent(commitEv, timeoutMs)
        if (!cr.accepted) {
          throw new Error(`Relay rejected reshare commit: ${cr.message}`)
        }

        for (let j = 0; j < opts.newTotalSigners; j++) {
          const targetPub = newTransportKps[j]!.pubkeyHex
          const subPayload: ResharePrivateSubsharePayload = {
            schema: "openagents.frostr-reshare-subshare.v1",
            ceremonyId,
            senderOldIndex: oldShare.index,
            receiverNewIndex: j,
            subshare32Hex: dealt.subshares32Hex[j]!
          }
          const plain = JSON.stringify(subPayload)
          const ck = core.singleConversationKey(oldShare.transportSecretHex, targetPub)
          const ct = core.nip44EncryptWithConvKey(ck, plain)
          const blindedH = sha256Hex(`${ck}:${crypto.randomBytes(16).toString("hex")}`)
          const privEv = core.signNostrEventSingleKey(oldShare.transportSecretHex, {
            created_at: Math.floor(Date.now() / 1000),
            kind: BIFROST_TRANSPORT_KIND,
            tags: [
              ["p", targetPub],
              ["h", blindedH],
              ["t", "oa:artifact:v1"]
            ],
            content: ct
          })
          const pr = await relay.publishEvent(privEv, timeoutMs)
          if (!pr.accepted) {
            throw new Error(`Relay rejected reshare subshare -> ${j}: ${pr.message}`)
          }
        }
      } finally {
        if (owned) relay.close()
      }
    })
  )

  const newResults = await Promise.all(
    newTransportKps.map(async (newKp, j) => {
      const { relay, owned } = await resolveNostrRelayTarget(opts.relayUrl, core, {
        timeoutMs,
        authSecretHex: newKp.secretHex
      })
      const pollStep = relay.isMultiRelayPool ? 250 : 40
      try {
        const commitsByOldId = await pollRelayUntil({
          timeoutMs,
          pollIntervalMs: pollStep,
          label: `reshare commitments for receiver ${j}`,
          query: () =>
            relay.queryEvents(
              [{ kinds: [SOV_KIND_RESHARE_COMMIT], "#e": [ceremonyTag] }],
              timeoutMs
            ),
          parse: (evs) => {
            const map = new Map<number, string>()
            for (const ev of evs) {
              try {
                const p = JSON.parse(ev.content) as ReshareBroadcastCommitPayload
                const expectedTransport = oldGroup.members.find(
                  (m) => m.index === p.senderOldIndex
                )?.transportPubkeyHex
                if (
                  p.schema === "openagents.frostr-reshare-commit.v1" &&
                  p.ceremonyId === ceremonyId &&
                  expectedTransport === ev.pubkey
                ) {
                  map.set(p.senderOldIndex, p.commitHex)
                }
              } catch (err) {
                recordNonFatalError("sovereign/relayDkgAndReshare", err, "reshare-parse")
              }
            }
            return map.size === oldIds.length ? map : null
          }
        })

        const subsharesByOldId = await pollRelayUntil({
          timeoutMs,
          pollIntervalMs: pollStep,
          label: `reshare private subshares for receiver ${j}`,
          query: () =>
            relay.queryEvents(
              [{ kinds: [BIFROST_TRANSPORT_KIND], "#p": [newKp.pubkeyHex] }],
              timeoutMs
            ),
          parse: (evs) => {
            const map = new Map<number, string>()
            for (const ev of evs) {
              try {
                const ck = core.singleConversationKey(newKp.secretHex, ev.pubkey)
                const plain = core.nip44DecryptWithConvKey(ck, ev.content)
                const p = JSON.parse(plain) as ResharePrivateSubsharePayload
                const expectedTransport = oldGroup.members.find(
                  (m) => m.index === p.senderOldIndex
                )?.transportPubkeyHex
                if (
                  p.schema === "openagents.frostr-reshare-subshare.v1" &&
                  p.ceremonyId === ceremonyId &&
                  p.receiverNewIndex === j &&
                  expectedTransport === ev.pubkey
                ) {
                  map.set(p.senderOldIndex, p.subshare32Hex)
                }
              } catch (err) {
                recordNonFatalError("sovereign/relayDkgAndReshare", err, "reshare-parse")
              }
            }
            return map.size === oldIds.length ? map : null
          }
        })

        const orderedSubshares: Array<string> = []
        const orderedCommits: Array<string> = []
        for (const oldId of oldIds) {
          const com = commitsByOldId.get(oldId)!
          const sub = subsharesByOldId.get(oldId)!
          const oldPubshare33Hex = oldGroup.members.find((m) => m.index === oldId)!.pubshare33Hex
          const ok = core.reshareCheck({
            commitHex: com,
            oldPubshare33Hex,
            senderOldIndex: oldId,
            oldSignerIds: oldIds,
            subshare32Hex: sub,
            receiverNewIndex: j,
            newTotalSigners: opts.newTotalSigners,
            newThreshold: opts.newThreshold
          })
          if (!ok) {
            throw new Error(
              `Feldman Lagrangian reshare check failed (old signer ${oldId} -> new signer ${j})`
            )
          }
          orderedCommits.push(com)
          orderedSubshares.push(sub)
        }

        return core.reshareFinish({
          receivedSubshares32Hex: orderedSubshares,
          allDealerCommitsHex: orderedCommits,
          newTotalSigners: opts.newTotalSigners,
          newThreshold: opts.newThreshold,
          expectedThreshPk33Hex: oldGroup.threshPk33Hex
        })
      } finally {
        if (owned) relay.close()
      }
    })
  )

  const newPubshares = newResults[0]!.newPubshares33Hex
  const members: Array<FrostrMemberDescriptor> = newTransportKps.map((kp, j) => ({
    index: j,
    pubshare33Hex: newPubshares[j]!,
    transportPubkeyHex: kp.pubkeyHex
  }))
  const newGroup: FrostrGroupCredential = {
    version: 1,
    threshold: opts.newThreshold,
    totalSigners: opts.newTotalSigners,
    threshPk33Hex: oldGroup.threshPk33Hex,
    agentPubkeyHex: oldGroup.agentPubkeyHex,
    members
  }
  const newShares: Array<FrostrShareCredential> = newResults.map((res, j) => ({
    version: 1,
    index: j,
    threshold: opts.newThreshold,
    totalSigners: opts.newTotalSigners,
    secshare32Hex: res.newSecshare32Hex,
    pubshare33Hex: newPubshares[j]!,
    threshPk33Hex: oldGroup.threshPk33Hex,
    agentPubkeyHex: oldGroup.agentPubkeyHex,
    transportSecretHex: newTransportKps[j]!.secretHex
  }))

  return {
    newGroup,
    newGroupCredential: encodeGroupCredential(newGroup),
    newShares,
    newShareCredentials: newShares.map((s) => encodeShareCredential(s))
  }
}
