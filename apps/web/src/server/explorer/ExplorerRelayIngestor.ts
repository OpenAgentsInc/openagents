/**
 * Channel 4 — Always-On Multi-Relay Nostr Indexer (`#15020` `EX-03`).
 *
 * Subscribes across all 6 `DEFAULT_SOVEREIGN_RELAY_URLS` (`offchain.pub`, `relay.primal.net`,
 * `bitcoiner.social`, `nos.lol`, `nostr.oxtr.dev`, `relay.openagents.com`) for:
 *   `kinds: [3189, 3191, 30180, 30192, 30212, 31920, 38000, 38004]`
 *
 * Security & correctness invariants:
 *   1. Explicitly drops and ignores `kind: 38005` (`NIP-VAULT`) before any parsing (`INV-EXP-06`).
 *   2. Verifies BIP-340 Schnorr `id` + `sig` via `@openagentsinc/shared/nip-schnorr.ts`.
 *   3. Advances monotonic `explorerIngestionCursors` per normalized relay URL.
 *   4. Strict Effect v4 (`0` `process.env`, `0` `console.*`, `0` `new Promise`, `0` `setTimeout`).
 */
import crypto from "node:crypto"
import {
  computeSettlementAnchorKey,
  ExplorerTxAttestationV1Schema,
  mapTraceAttributionToDisclosure,
  type ExplorerTxAttestationV1,
  type RawExplorerTransactionInput
} from "@openagentsinc/shared/explorer.ts"
import {
  pubkeyHexToNpub,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { Clock, Config, Context, Duration, Effect, Layer, Option, Schema } from "effect"
import type { NostrWebSocketLike, WebSocketFactory } from "../lib/nostrRelayPublisher.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "./ExplorerLedgerService.ts"

export const DEFAULT_EXPLORER_SOVEREIGN_RELAYS: ReadonlyArray<string> = [
  "wss://offchain.pub",
  "wss://relay.primal.net",
  "wss://bitcoiner.social",
  "wss://nos.lol",
  "wss://nostr.oxtr.dev",
  "wss://relay.openagents.com"
] as const

export const EXPLORER_INDEXED_NOSTR_KINDS = [
  3189,
  3191,
  30180,
  30192,
  30212,
  31920,
  38000,
  38004
] as const

export const EXPLORER_FORBIDDEN_NIP_VAULT_KIND = 38005 as const

export interface RelayIngestPassResult {
  readonly relaysPolled: number
  readonly eventsReceived: number
  readonly eventsAdmitted: number
  readonly droppedNipVaultCount: number
  readonly rejectedInvalidSigCount: number
  readonly cursorsUpdated: number
}

export interface ExplorerRelayIngestorOptions {
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly limitPerRelay?: number | undefined
  readonly webSocketFactory?: WebSocketFactory | undefined
}

export interface ExplorerRelayIngestorApi {
  readonly getRelayUrls: () => ReadonlyArray<string>
  readonly ingestRawEvents: (
    sourceRelayUrl: string,
    events: ReadonlyArray<unknown>,
    nowMs?: number
  ) => Effect.Effect<RelayIngestPassResult>
  readonly pollAllRelaysOnce: (opts?: {
    readonly nowMs?: number | undefined
  }) => Effect.Effect<RelayIngestPassResult>
}

const defaultWsFactory: WebSocketFactory | undefined =
  typeof globalThis.WebSocket === "function"
    ? (url: string) => new globalThis.WebSocket(url) as unknown as NostrWebSocketLike
    : undefined

const findTagValue = (tags: ReadonlyArray<ReadonlyArray<string>>, name: string): string | null => {
  for (const t of tags) {
    if (t.length >= 2 && t[0] === name && typeof t[1] === "string" && t[1].trim().length > 0) {
      return t[1].trim()
    }
  }
  return null
}

const parseJsonSafe = (text: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export class ExplorerRelayIngestor extends Context.Service<
  ExplorerRelayIngestor,
  ExplorerRelayIngestorApi
>()("openagents/ExplorerRelayIngestor") {
  static readonly make = (
    ledger: ExplorerLedgerServiceApi,
    options: ExplorerRelayIngestorOptions = {}
  ): ExplorerRelayIngestorApi => {
    const relayUrls =
      options.relayUrls && options.relayUrls.length > 0
        ? [...options.relayUrls]
        : [...DEFAULT_EXPLORER_SOVEREIGN_RELAYS]
    const timeoutMs = Math.max(250, Math.trunc(options.timeoutMs ?? 4_000))
    const limitPerRelay = Math.min(256, Math.max(1, Math.trunc(options.limitPerRelay ?? 100)))
    const wsFactory = options.webSocketFactory ?? defaultWsFactory

    const processVerifiedEvent = (
      relayUrl: string,
      ev: SignedNostrEvent,
      nowMs: number
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const signerPk = ev.pubkey.toLowerCase()
        const signerNpub = pubkeyHexToNpub(signerPk)
        const signerActorKey = `npub:${signerNpub}`
        const settledAtMs = ev.created_at * 1000

        // 1. kind:38000 — NIP-SOV Sovereign Agent Profile
        if (ev.kind === 38000) {
          const body = parseJsonSafe(ev.content)
          const name =
            (typeof body?.["name"] === "string" ? body["name"] : null) ??
            findTagValue(ev.tags, "name") ??
            undefined
          const taproot =
            (typeof body?.["taproot_address"] === "string" ? body["taproot_address"] : null) ??
            findTagValue(ev.tags, "taproot")
          const spark =
            (typeof body?.["spark_address"] === "string" ? body["spark_address"] : null) ??
            findTagValue(ev.tags, "spark")
          yield* ledger.upsertSovereignActorMetadata({
            actorKey: signerActorKey,
            actorKind: "sovereign_agent",
            displayName: name,
            npub: signerNpub,
            pubkeyHex: signerPk,
            taprootAddress: taproot,
            sparkAddress: spark,
            updatedAtMs: settledAtMs
          })
          return true
        }

        // 2. kind:38004 — NIP-SOV Share-2 Treasury Balance Statement
        if (ev.kind === 38004) {
          const body = parseJsonSafe(ev.content)
          const balRaw =
            typeof body?.["balance_sats"] === "number"
              ? body["balance_sats"]
              : typeof body?.["remainingBalanceSats"] === "number"
                ? body["remainingBalanceSats"]
                : Number(findTagValue(ev.tags, "balance_sats") ?? NaN)
          yield* ledger.upsertSovereignActorMetadata({
            actorKey: signerActorKey,
            actorKind: "sovereign_agent",
            npub: signerNpub,
            pubkeyHex: signerPk,
            ...(Number.isFinite(balRaw) && balRaw >= 0
              ? { treasuryBalanceSats: Math.trunc(balRaw) }
              : {}),
            latestKind38004EventId: ev.id,
            updatedAtMs: settledAtMs
          })
          return true
        }

        // 3. kind:3191 — Explorer Tx Attestation OR Spark FROST Delivery Receipt
        if (ev.kind === 3191) {
          const body = parseJsonSafe(ev.content)
          if (body && body["schema"] === "openagents.explorer.tx-attestation.v1") {
            const decodedOpt = Schema.decodeUnknownOption(ExplorerTxAttestationV1Schema)({
              ...body,
              nostrSigEvent: ev
            })
            if (Option.isSome(decodedOpt)) {
              const res = yield* ledger
                .ingestAttestations([decodedOpt.value as ExplorerTxAttestationV1], {
                  authenticatedPubkeyHex: signerPk,
                  ingestionSource: `relay:${relayUrl}`,
                  nowMs
                })
                .pipe(Effect.orElseSucceed(() => ({ accepted: 0, results: [] })))
              return res.accepted > 0
            }
          }

          const sparkId =
            (typeof body?.["spark_transfer_id"] === "string" ? body["spark_transfer_id"] : null) ??
            (typeof body?.["transferId"] === "string" ? body["transferId"] : null) ??
            findTagValue(ev.tags, "spark")
          const recipientPk =
            (typeof body?.["recipient_pubkey"] === "string" ? body["recipient_pubkey"] : null) ??
            findTagValue(ev.tags, "p")
          const amountSatsRaw =
            typeof body?.["amount_sats"] === "number"
              ? body["amount_sats"]
              : Number(findTagValue(ev.tags, "amount_sats") ?? NaN)

          if (
            sparkId &&
            recipientPk &&
            /^[0-9a-f]{64}$/i.test(recipientPk) &&
            Number.isFinite(amountSatsRaw) &&
            amountSatsRaw > 0
          ) {
            const sats = Math.trunc(amountSatsRaw)
            const msat = sats * 1000
            const payeeActorKey = `npub:${pubkeyHexToNpub(recipientPk.toLowerCase())}`
            const hasShare2Sig =
              Boolean(body?.["share2_verified"]) || Boolean(findTagValue(ev.tags, "share2_sig"))
            const rawTx: RawExplorerTransactionInput = {
              settlementAnchorKey: computeSettlementAnchorKey({
                kind: "spark",
                transferId: sparkId
              }),
              parentTxId: null,
              txKind: "p2p_spark_transfer",
              status: "settled",
              rail: "spark_l2",
              primaryUnit: "sats",
              realBitcoinMoved: true,
              verificationTier: hasShare2Sig
                ? "tier_3_rail_or_share2_verified"
                : "tier_1_unilateral_signed_claim",
              disclosureLevel: "L0_public_full",
              createdAtMs: settledAtMs,
              settledAtMs,
              summary:
                typeof body?.["memo"] === "string" && body["memo"].trim().length > 0
                  ? body["memo"]
                  : `Spark transfer (${sats} sats)`,
              conservation: {
                grossInMsat: msat,
                settledPayeesMsat: msat,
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
                workKind: "spark_delivery",
                primaryArtifactKey: findTagValue(ev.tags, "a"),
                artifactLabel: null
              },
              legs: [
                {
                  direction: "debit",
                  actorKey: signerActorKey,
                  counterpartyActorKey: payeeActorKey,
                  legDisclosureLevel: "L0_public_full",
                  role: "peer_sender",
                  shareBps: 10000,
                  amountMsat: msat,
                  amountSats: sats,
                  amountUsdMicros: 0,
                  status: "settled",
                  workKind: "spark_delivery",
                  artifactKey: null
                },
                {
                  direction: "credit",
                  actorKey: payeeActorKey,
                  counterpartyActorKey: signerActorKey,
                  legDisclosureLevel: "L0_public_full",
                  role: "peer_recipient",
                  shareBps: 10000,
                  amountMsat: msat,
                  amountSats: sats,
                  amountUsdMicros: 0,
                  status: "settled",
                  workKind: "spark_delivery",
                  artifactKey: null
                }
              ],
              proofs: [
                {
                  kind: "nostr_kind_3191",
                  ref: ev.id,
                  signerPubkeyHex: signerPk,
                  relayHint: relayUrl,
                  verifiedAtMs: settledAtMs
                },
                {
                  kind: "spark_transfer",
                  ref: sparkId,
                  signerPubkeyHex: signerPk,
                  verifiedAtMs: settledAtMs
                }
              ]
            }
            const recorded = yield* ledger
              .recordTransaction(rawTx, {
                ingestionSource: `relay:${relayUrl}`,
                hasSenderSig: true,
                senderPubkeyHex: signerPk,
                hasRailOrShare2Proof: hasShare2Sig,
                nowMs
              })
              .pipe(Effect.orElseSucceed(() => null))
            return recorded !== null
          }
          return false
        }

        // 4. kind:31920 — Trace Sale Agreement
        if (ev.kind === 31920) {
          const body = parseJsonSafe(ev.content)
          const sparkId =
            (typeof body?.["sparkTransferId"] === "string" ? body["sparkTransferId"] : null) ??
            findTagValue(ev.tags, "spark")
          const buyerPk =
            (typeof body?.["buyerPubkeyHex"] === "string" ? body["buyerPubkeyHex"] : null) ??
            findTagValue(ev.tags, "p")
          const totalSats =
            typeof body?.["totalPayoutSats"] === "number"
              ? Math.trunc(body["totalPayoutSats"])
              : Number(findTagValue(ev.tags, "amount_sats") ?? NaN)
          if (
            sparkId &&
            buyerPk &&
            /^[0-9a-f]{64}$/i.test(buyerPk) &&
            Number.isFinite(totalSats) &&
            totalSats > 0
          ) {
            const buyerActor = `npub:${pubkeyHexToNpub(buyerPk.toLowerCase())}`
            const attrRaw = body?.["attribution"]
            const visRaw = body?.["visibility"]
            const sellerDisc = mapTraceAttributionToDisclosure(
              attrRaw === "anonymous" || attrRaw === "none" ? attrRaw : "npub",
              visRaw === "private" ? "private" : "public"
            )
            const msat = totalSats * 1000
            const digest =
              typeof body?.["stepsDigest"] === "string"
                ? `atif:${body["stepsDigest"]}`
                : findTagValue(ev.tags, "d")
            const rec = yield* ledger
              .recordTransaction(
                {
                  settlementAnchorKey: computeSettlementAnchorKey({
                    kind: "spark",
                    transferId: sparkId
                  }),
                  parentTxId: null,
                  txKind: "earn_trace_sale",
                  status: "settled",
                  rail: "spark_l2",
                  primaryUnit: "sats",
                  realBitcoinMoved: true,
                  verificationTier: "tier_1_unilateral_signed_claim",
                  disclosureLevel: "L0_public_full",
                  createdAtMs: settledAtMs,
                  settledAtMs,
                  summary: `ATIF trace sale agreement (${totalSats} sats)`,
                  conservation: {
                    grossInMsat: msat,
                    settledPayeesMsat: msat,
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
                    primaryArtifactKey: digest,
                    artifactLabel: digest
                  },
                  legs: [
                    {
                      direction: "debit",
                      actorKey: buyerActor,
                      counterpartyActorKey: signerActorKey,
                      legDisclosureLevel: "L0_public_full",
                      role: "trace_buyer",
                      shareBps: 10000,
                      amountMsat: msat,
                      amountSats: totalSats,
                      amountUsdMicros: 0,
                      status: "settled",
                      workKind: "atif_trace",
                      artifactKey: digest
                    },
                    {
                      direction: "credit",
                      actorKey: signerActorKey,
                      counterpartyActorKey: buyerActor,
                      legDisclosureLevel: sellerDisc,
                      role: "trace_seller",
                      shareBps: 10000,
                      amountMsat: msat,
                      amountSats: totalSats,
                      amountUsdMicros: 0,
                      status: "settled",
                      workKind: "atif_trace",
                      artifactKey: digest
                    }
                  ],
                  proofs: [
                    {
                      kind: "nostr_kind_31920",
                      ref: ev.id,
                      signerPubkeyHex: signerPk,
                      relayHint: relayUrl,
                      verifiedAtMs: settledAtMs
                    },
                    {
                      kind: "spark_transfer",
                      ref: sparkId,
                      verifiedAtMs: settledAtMs
                    }
                  ]
                },
                {
                  ingestionSource: `relay:${relayUrl}`,
                  ownerPubkeyHex: signerPk,
                  hasRecipientSig: true,
                  recipientPubkeyHex: signerPk,
                  nowMs
                }
              )
              .pipe(Effect.orElseSucceed(() => null))
            return rec !== null
          }
          return false
        }

        // 5. kinds 3189 (NIP-EVAL), 30180 (NIP-CAP), 30192 (NIP-MKT), 30212 (ModuleStack)
        if (
          ev.kind === 3189 ||
          ev.kind === 30180 ||
          ev.kind === 30192 ||
          ev.kind === 30212
        ) {
          yield* ledger.upsertSovereignActorMetadata({
            actorKey: signerActorKey,
            npub: signerNpub,
            pubkeyHex: signerPk,
            updatedAtMs: settledAtMs
          })
          return true
        }

        return false
      })

    const ingestRawEvents: ExplorerRelayIngestorApi["ingestRawEvents"] = Effect.fn(
      "ExplorerRelayIngestor.ingestRawEvents"
    )(function* (sourceRelayUrl, events, explicitNowMs) {
      const nowMs = explicitNowMs ?? (yield* Clock.currentTimeMillis)
      let droppedNipVaultCount = 0
      let rejectedInvalidSigCount = 0
      let eventsAdmitted = 0
      let maxCreatedAtSec = 0
      let lastEventId: string | null = null

      for (const rawEv of events) {
        if (!rawEv || typeof rawEv !== "object" || Array.isArray(rawEv)) continue
        const rec = rawEv as Record<string, unknown>

        // HARD SECURITY GATE (`INV-EXP-06`): Drop NIP-VAULT kind 38005 immediately
        if (rec["kind"] === EXPLORER_FORBIDDEN_NIP_VAULT_KIND) {
          droppedNipVaultCount += 1
          continue
        }

        if (
          typeof rec["kind"] !== "number" ||
          !(EXPLORER_INDEXED_NOSTR_KINDS as ReadonlyArray<number>).includes(rec["kind"])
        ) {
          continue
        }

        const sigCheck = verifyNostrEvent(rec)
        if (!sigCheck.ok) {
          rejectedInvalidSigCount += 1
          continue
        }

        const signed = rec as unknown as SignedNostrEvent
        const admitted = yield* processVerifiedEvent(sourceRelayUrl, signed, nowMs)
        if (admitted) {
          eventsAdmitted += 1
        }
        if (signed.created_at >= maxCreatedAtSec) {
          maxCreatedAtSec = signed.created_at
          lastEventId = signed.id
        }
      }

      let cursorsUpdated = 0
      if (maxCreatedAtSec > 0) {
        const sourceId = `relay:${sourceRelayUrl.trim().toLowerCase()}`
        const prev = yield* ledger.getIngestionCursor(sourceId)
        yield* ledger.advanceIngestionCursor({
          sourceId,
          lastEventCreatedAtSec: maxCreatedAtSec,
          lastEventId,
          ch103SetDigest: null,
          processedCount: (prev?.processedCount ?? 0) + eventsAdmitted,
          updatedAtMs: nowMs
        })
        cursorsUpdated = 1
      }

      return {
        relaysPolled: 1,
        eventsReceived: events.length,
        eventsAdmitted,
        droppedNipVaultCount,
        rejectedInvalidSigCount,
        cursorsUpdated
      }
    })

    const fetchRelayEvents = (
      relayUrl: string,
      sinceSec: number
    ): Effect.Effect<ReadonlyArray<unknown>> => {
      if (!wsFactory) return Effect.succeed([])
      const subId = `exp-${crypto.randomBytes(6).toString("hex")}`
      return Effect.callback<ReadonlyArray<unknown>>((resume) => {
        let settled = false
        const collected: Array<unknown> = []
        let ws: NostrWebSocketLike
        try {
          ws = wsFactory(relayUrl)
        } catch {
          resume(Effect.succeed([]))
          return
        }
        const finish = () => {
          if (settled) return
          settled = true
          try {
            ws.close()
          } catch {
            // ignore close error
          }
          resume(Effect.succeed(collected))
        }
        const onMsg = (raw: unknown) => {
          const text =
            typeof raw === "string"
              ? raw
              : raw instanceof Uint8Array
                ? new TextDecoder().decode(raw)
                : null
          if (!text) return
          try {
            const parsed = JSON.parse(text) as unknown
            if (!Array.isArray(parsed)) return
            if (parsed[0] === "EVENT" && parsed[1] === subId && parsed[2] !== undefined) {
              collected.push(parsed[2])
            } else if ((parsed[0] === "EOSE" || parsed[0] === "CLOSED") && parsed[1] === subId) {
              finish()
            }
          } catch {
            return
          }
        }
        const onOpen = () => {
          try {
            ws.send(
              JSON.stringify([
                "REQ",
                subId,
                {
                  kinds: [...EXPLORER_INDEXED_NOSTR_KINDS],
                  since: sinceSec,
                  limit: limitPerRelay
                }
              ])
            )
          } catch {
            finish()
          }
        }
        if (typeof ws.addEventListener === "function") {
          ws.addEventListener("open", onOpen)
          ws.addEventListener("message", (ev) => onMsg(ev?.data))
          ws.addEventListener("error", finish)
          ws.addEventListener("close", finish)
        } else {
          ws.onopen = onOpen
          ws.onmessage = (ev) => onMsg(ev?.data)
          ws.onerror = finish
          ws.onclose = finish
        }
        return Effect.sync(() => {
          settled = true
          try {
            ws.close()
          } catch {
            // ignore
          }
        })
      }).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.map((opt) => (Option.isSome(opt) ? opt.value : []))
      )
    }

    const pollAllRelaysOnce: ExplorerRelayIngestorApi["pollAllRelaysOnce"] = Effect.fn(
      "ExplorerRelayIngestor.pollAllRelaysOnce"
    )(function* (opts) {
      const nowMs = opts?.nowMs ?? (yield* Clock.currentTimeMillis)
      let eventsReceived = 0
      let eventsAdmitted = 0
      let droppedNipVaultCount = 0
      let rejectedInvalidSigCount = 0
      let cursorsUpdated = 0

      for (const relayUrl of relayUrls) {
        const sourceId = `relay:${relayUrl.trim().toLowerCase()}`
        const cursor = yield* ledger.getIngestionCursor(sourceId)
        const sinceSec = cursor ? cursor.lastEventCreatedAtSec : 0
        const batch = yield* fetchRelayEvents(relayUrl, sinceSec)
        const res = yield* ingestRawEvents(relayUrl, batch, nowMs)
        eventsReceived += res.eventsReceived
        eventsAdmitted += res.eventsAdmitted
        droppedNipVaultCount += res.droppedNipVaultCount
        rejectedInvalidSigCount += res.rejectedInvalidSigCount
        cursorsUpdated += res.cursorsUpdated
      }

      return {
        relaysPolled: relayUrls.length,
        eventsReceived,
        eventsAdmitted,
        droppedNipVaultCount,
        rejectedInvalidSigCount,
        cursorsUpdated
      }
    })

    return ExplorerRelayIngestor.of({
      getRelayUrls: () => relayUrls,
      ingestRawEvents,
      pollAllRelaysOnce
    })
  }

  static readonly layerFromEnv: Layer.Layer<
    ExplorerRelayIngestor,
    never,
    ExplorerLedgerService
  > = Layer.effect(
    ExplorerRelayIngestor,
    Effect.gen(function* () {
      const ledger = yield* ExplorerLedgerService
      const relaysCsvOpt = yield* Config.option(Config.String("OA_EXPLORER_RELAYS")).pipe(
        Effect.orElseSucceed(() => Option.none<string>())
      )
      const customUrls = Option.isSome(relaysCsvOpt)
        ? relaysCsvOpt.value
            .split(",")
            .map((u) => u.trim())
            .filter((u) => u.startsWith("wss://") || u.startsWith("ws://"))
        : undefined
      return ExplorerRelayIngestor.make(ledger, {
        ...(customUrls && customUrls.length > 0 ? { relayUrls: customUrls } : {})
      })
    })
  )
}
