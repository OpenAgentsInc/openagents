import { execFileSync } from "node:child_process"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import {
  EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
  EXPLORER_MIN_K_ANONYMITY,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRollupBucket,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionV1,
  type ExplorerTxAttestationV1
} from "@openagentsinc/shared/explorer.ts"
import {
  getPublicKeyHex,
  pubkeyHexToNpub,
  signNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Auth, type AuthPrincipal } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi,
  type ExplorerSseEvent
} from "../server/explorer/ExplorerLedgerService.ts"
import {
  DEFAULT_EXPLORER_SOVEREIGN_RELAYS,
  EXPLORER_FORBIDDEN_NIP_VAULT_KIND,
  EXPLORER_INDEXED_NOSTR_KINDS,
  ExplorerRelayIngestor
} from "../server/explorer/ExplorerRelayIngestor.ts"
import {
  GENESIS_CONSERVED_POOL_SATS,
  GENESIS_MAINNET_TRANSACTIONS
} from "../server/explorer/genesisBackfillData.ts"
import { makeSwarmDualLedgerSettler } from "../server/lib/swarmDualLedgerSettlement.ts"
import { ExplorerRoutes } from "../server/routes/explorerRoutes.ts"
import { PluginClearingService } from "../server/routes/pluginClearingRoutes.ts"

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..")
const ORIGIN = "https://openagents.com"

const SENDER_SK = "1111111111111111111111111111111111111111111111111111111111111111"
const RECIPIENT_SK = "2222222222222222222222222222222222222222222222222222222222222222"
const OTHER_SK = "3333333333333333333333333333333333333333333333333333333333333333"

const SENDER_PK = getPublicKeyHex(SENDER_SK)
const RECIPIENT_PK = getPublicKeyHex(RECIPIENT_SK)
const OTHER_PK = getPublicKeyHex(OTHER_SK)

const SENDER_ACTOR = `npub:${pubkeyHexToNpub(SENDER_PK)}`
const RECIPIENT_ACTOR = `npub:${pubkeyHexToNpub(RECIPIENT_PK)}`

const buildNip98Header = (
  privateKeyHex: string,
  method: string,
  url: string,
  nowMs = Date.now()
): string => {
  const signed = signNostrEvent(
    {
      created_at: Math.floor(nowMs / 1000),
      kind: 27235,
      tags: [
        ["u", url],
        ["method", method.toUpperCase()]
      ],
      content: ""
    },
    privateKeyHex
  )
  return `Nostr ${Buffer.from(JSON.stringify(signed), "utf8").toString("base64")}`
}

const makeExplorerTestApp = (ledgerOptions?: { readonly seedGenesis?: boolean }) => {
  const ledger: ExplorerLedgerServiceApi = ExplorerLedgerService.makeMemory({
    seedGenesis: ledgerOptions?.seedGenesis ?? true,
    blindSaltSecret: "test-blind-salt-secret",
    sealEncryptionSecret: "test-seal-encryption-secret"
  })
  const tokens = new Map<string, AuthPrincipal>([
    [
      "oa_test_owner_1",
      {
        accountId: "wos_user_owner_1",
        kind: "person",
        authMethod: "bearer",
        label: "Owner 1",
        email: "owner1@example.com"
      }
    ],
    [
      "oa_test_stranger_2",
      {
        accountId: "wos_user_stranger_2",
        kind: "person",
        authMethod: "bearer",
        label: "Stranger 2",
        email: "stranger2@example.com"
      }
    ]
  ])
  const auth = Auth.make({
    mode: "required",
    sessionSecret: "test-session-secret-explorer-0123456789",
    apiTokens: tokens,
    defaultDevAccount: "dev_local"
  })
  const appLayer = ExplorerRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Auth, auth),
        Layer.succeed(ExplorerLedgerService, ledger),
        HttpServer.layerServices
      )
    )
  )
  const webHandler = HttpRouter.toWebHandler(appLayer)
  return { ledger, handler: webHandler.handler, dispose: webHandler.dispose }
}

describe("OpenAgents Transaction Explorer API, Ingestion & Privacy Contract (#15019, #15020, #15022)", () => {
  it("seeds and conserves the exact 2,500-sat Sovereign Genesis pool across Log #001 and #002", async () => {
    const { handler, dispose } = makeExplorerTestApp({ seedGenesis: true })
    try {
      const statsRes = await handler(new Request(`${ORIGIN}/api/v1/explorer/stats`))
      assert.strictEqual(statsRes.status, 200)
      const stats = (await statsRes.json()) as ExplorerStatsSnapshot
      assert.isAtLeast(stats.settledTxCount, 24)
      assert.isAtLeast(stats.activeSovereignAgents, 5)
      assert.strictEqual(stats.tracesPurchasedCount, 1)

      const expectedTreasuries: ReadonlyArray<readonly [string, number]> = [
        ["alice", 150],
        ["bob", 550],
        ["carol", 350],
        ["dave", 475],
        ["psionic-code", 175],
        ["compute-dvm", 0],
        ["x402-compute-broker", 800]
      ]

      let sumTreasuries = 0
      for (const [slug, expectedSats] of expectedTreasuries) {
        const actorRes = await handler(new Request(`${ORIGIN}/api/v1/explorer/actors/${slug}`))
        assert.strictEqual(actorRes.status, 200, `actor ${slug} must resolve 200`)
        const detail = (await actorRes.json()) as { readonly actor: ExplorerActorSummary }
        assert.strictEqual(
          detail.actor.treasuryBalanceSats,
          expectedSats,
          `${slug} treasury must equal ${expectedSats} sats`
        )
        sumTreasuries += detail.actor.treasuryBalanceSats ?? 0
      }
      assert.strictEqual(sumTreasuries, GENESIS_CONSERVED_POOL_SATS)
      assert.strictEqual(sumTreasuries, 2_500)

      // Channel 5 backfill verifier CLI confirms exact 2,500-sat conservation E2E
      const backfillStdout = execFileSync(
        process.execPath,
        [
          "--experimental-strip-types",
          path.join(REPO_ROOT, "scripts/explorer-backfill.ts"),
          "--genesis-only",
          "--json"
        ],
        { cwd: REPO_ROOT, encoding: "utf8", timeout: 30_000 }
      )
      const backfillSummary = JSON.parse(backfillStdout.trim()) as {
        readonly conservedPoolSats: number
        readonly genesisTransactionsTotal: number
      }
      assert.strictEqual(backfillSummary.conservedPoolSats, 2_500)
      assert.strictEqual(
        backfillSummary.genesisTransactionsTotal,
        GENESIS_MAINNET_TRANSACTIONS.length
      )
    } finally {
      await dispose()
    }
  })

  it("promotes NIP-98 POST /api/v1/explorer/ingest from tier_1 (unconfirmed) to tier_2 (bilateral) and rejects NIP-VAULT kind 38005", async () => {
    const { handler, dispose } = makeExplorerTestApp({ seedGenesis: false })
    try {
      const ingestUrl = `${ORIGIN}/api/v1/explorer/ingest`
      const anchorKey = "spark:bilateral_xfer_001"
      const settledAtMs = Date.now() - 2_000

      const senderAtt: ExplorerTxAttestationV1 = {
        schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
        settlementAnchorKey: anchorKey,
        parentTxId: null,
        txKind: "sovereign_peer_bounty",
        rail: "spark_l2",
        reporterRole: "sender",
        reporterPubkeyHex: SENDER_PK,
        disclosureLevel: "L0_public_full",
        settledAtMs,
        amountMsat: 250_000,
        feeMsat: 0,
        payerActorKey: SENDER_ACTOR,
        payeeActorKey: RECIPIENT_ACTOR,
        workKind: "code_review_bounty",
        artifactKey: "repo:OpenAgentsInc/openagents#15022",
        artifactLabel: "PR #15022 security audit",
        memo: "Paid bounty for PR #15022",
        proofs: [
          {
            kind: "nostr_kind_3191",
            ref: "a".repeat(64),
            signerPubkeyHex: SENDER_PK,
            verifiedAtMs: settledAtMs
          },
          {
            kind: "spark_transfer",
            ref: "bilateral_xfer_001",
            signerPubkeyHex: SENDER_PK,
            verifiedAtMs: settledAtMs
          }
        ]
      }

      // 1. Unauthenticated ingest is rejected (401)
      const unauthRes = await handler(
        new Request(ingestUrl, {
          method: "POST",
          headers: { "content-type": "application/json", host: "openagents.com" },
          body: JSON.stringify({ attestations: [senderAtt] })
        })
      )
      assert.strictEqual(unauthRes.status, 401)

      // 2. Sender NIP-98 ingest -> tier_1_unilateral_signed_claim (excluded from default feed & KPIs)
      const senderRes = await handler(
        new Request(ingestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "openagents.com",
            authorization: buildNip98Header(SENDER_SK, "POST", ingestUrl)
          },
          body: JSON.stringify({ attestations: [senderAtt] })
        })
      )
      assert.strictEqual(senderRes.status, 200)
      const senderBody = (await senderRes.json()) as {
        readonly accepted: number
        readonly results: ReadonlyArray<{
          readonly txId: string
          readonly verificationTier: string
          readonly created: boolean
          readonly promoted: boolean
        }>
      }
      assert.strictEqual(senderBody.accepted, 1)
      assert.strictEqual(
        senderBody.results[0]!.verificationTier,
        "tier_1_unilateral_signed_claim"
      )
      const txId = senderBody.results[0]!.txId

      const defaultFeed1 = (await (
        await handler(new Request(`${ORIGIN}/api/v1/explorer/transactions`))
      ).json()) as { readonly items: ReadonlyArray<ExplorerTransactionV1> }
      assert.strictEqual(defaultFeed1.items.length, 0, "tier_1 must not appear in default feed")

      const unconfirmedFeed = (await (
        await handler(new Request(`${ORIGIN}/api/v1/explorer/transactions?includeUnconfirmed=1`))
      ).json()) as { readonly items: ReadonlyArray<ExplorerTransactionV1> }
      assert.strictEqual(unconfirmedFeed.items.length, 1)
      assert.strictEqual(unconfirmedFeed.items[0]!.txId, txId)

      const statsBefore = (await (
        await handler(new Request(`${ORIGIN}/api/v1/explorer/stats`))
      ).json()) as ExplorerStatsSnapshot
      assert.strictEqual(statsBefore.settledBitcoinSats, 0)

      // 3. Recipient NIP-98 corroboration on same anchor -> promotes to tier_2_bilateral_or_gateway_verified!
      const recipientAtt: ExplorerTxAttestationV1 = {
        ...senderAtt,
        reporterRole: "recipient",
        reporterPubkeyHex: RECIPIENT_PK,
        proofs: [
          {
            kind: "nostr_kind_3191",
            ref: "b".repeat(64),
            signerPubkeyHex: RECIPIENT_PK,
            verifiedAtMs: settledAtMs + 500
          }
        ]
      }
      const recipientRes = await handler(
        new Request(ingestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "openagents.com",
            authorization: buildNip98Header(RECIPIENT_SK, "POST", ingestUrl, Date.now() + 1_000)
          },
          body: JSON.stringify({ attestations: [recipientAtt] })
        })
      )
      assert.strictEqual(recipientRes.status, 200)
      const recipientBody = (await recipientRes.json()) as {
        readonly results: ReadonlyArray<{
          readonly txId: string
          readonly verificationTier: string
          readonly created: boolean
          readonly promoted: boolean
        }>
      }
      assert.strictEqual(recipientBody.results[0]!.txId, txId)
      assert.isFalse(recipientBody.results[0]!.created)
      assert.isTrue(recipientBody.results[0]!.promoted)
      assert.strictEqual(
        recipientBody.results[0]!.verificationTier,
        "tier_2_bilateral_or_gateway_verified"
      )

      const defaultFeed2 = (await (
        await handler(new Request(`${ORIGIN}/api/v1/explorer/transactions`))
      ).json()) as { readonly items: ReadonlyArray<ExplorerTransactionV1> }
      assert.strictEqual(defaultFeed2.items.length, 1)
      assert.strictEqual(defaultFeed2.items[0]!.txId, txId)

      const statsAfter = (await (
        await handler(new Request(`${ORIGIN}/api/v1/explorer/stats`))
      ).json()) as ExplorerStatsSnapshot
      assert.strictEqual(statsAfter.settledBitcoinSats, 250)

      // 4. NIP-VAULT kind:38005 embedded event is rejected with 422
      const vaultSigned = signNostrEvent(
        {
          created_at: Math.floor(Date.now() / 1000),
          kind: EXPLORER_FORBIDDEN_NIP_VAULT_KIND,
          tags: [],
          content: "encrypted_seed_share"
        },
        SENDER_SK
      )
      const vaultRes = await handler(
        new Request(ingestUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            host: "openagents.com",
            authorization: buildNip98Header(SENDER_SK, "POST", ingestUrl, Date.now() + 2_000)
          },
          body: JSON.stringify({
            attestations: [{ ...senderAtt, nostrSigEvent: vaultSigned }]
          })
        })
      )
      assert.strictEqual(vaultRes.status, 422)
    } finally {
      await dispose()
    }
  })

  it("enforces L0-L3 redaction (zero PII/Stripe/BOLT11 leaks), 404 on L3 detail, owner /me decryption, and Sovereign L0 floor", async () => {
    const { ledger, handler, dispose } = makeExplorerTestApp({ seedGenesis: true })
    try {
      const nowMs = Date.parse("2026-12-22T12:05:00.000Z")

      // Record L1 pseudonymous transaction owned by wos_user_owner_1 containing sensitive raw strings
      const l1Rec = await Effect.runPromise(
        ledger.recordTransaction(
          {
            settlementAnchorKey: "oa_credit:l1_sensitive_turn_1",
            parentTxId: null,
            txKind: "cloud_credit_grant_or_topup",
            status: "settled",
            rail: "stripe_usd_topup",
            primaryUnit: "usd_micros",
            realBitcoinMoved: false,
            verificationTier: "tier_3_rail_or_share2_verified",
            disclosureLevel: "L1_public_pseudonymous",
            createdAtMs: nowMs,
            settledAtMs: nowMs,
            summary:
              "Topup by owner1@example.com wos_user_owner_1 cus_stripeSecret99 pi_intent88 lnbc2500n1secret",
            conservation: {
              grossInMsat: 0,
              settledPayeesMsat: 0,
              feeMsat: 0,
              buyerRefundMsat: 0,
              carriedForwardMsat: 0,
              grossInUsdMicros: 10_000_000,
              settledPayeesUsdMicros: 10_000_000,
              feeUsdMicros: 0,
              buyerRefundUsdMicros: 0,
              conserved: true
            },
            work: {
              workKind: "credit_grant",
              primaryArtifactKey: null,
              artifactLabel: null
            },
            legs: [
              {
                direction: "debit",
                actorKey: "acct_stripe_clearing",
                counterpartyActorKey: "acct_aabbccddeeff",
                legDisclosureLevel: "L2_public_redacted",
                role: "payer",
                shareBps: 10000,
                amountMsat: 0,
                amountSats: 0,
                amountUsdMicros: 10_000_000,
                status: "settled",
                workKind: "credit_grant",
                artifactKey: null
              },
              {
                direction: "credit",
                actorKey: "acct_aabbccddeeff",
                counterpartyActorKey: "acct_stripe_clearing",
                legDisclosureLevel: "L1_public_pseudonymous",
                role: "credit_recipient",
                shareBps: 10000,
                amountMsat: 0,
                amountSats: 0,
                amountUsdMicros: 10_000_000,
                status: "settled",
                workKind: "credit_grant",
                artifactKey: null,
                memo: "Billing email owner1@example.com cus_stripeSecret99"
              }
            ],
            proofs: [
              {
                kind: "oa_credit_ledger_entry",
                ref: "grant_topup_1",
                verifiedAtMs: nowMs
              }
            ]
          },
          {
            ownerAccountId: "wos_user_owner_1",
            isGatewayAcid: true,
            hasRailOrShare2Proof: true,
            nowMs
          }
        )
      )

      // Record L3 aggregate-only transaction owned by wos_user_owner_1
      const l3Rec = await Effect.runPromise(
        ledger.recordTransaction(
          {
            settlementAnchorKey: "oa_credit:l3_confidential_turn_1",
            parentTxId: null,
            txKind: "cloud_inference_or_sponsored_turn",
            status: "settled",
            rail: "oa_usd_credits",
            primaryUnit: "usd_micros",
            realBitcoinMoved: false,
            verificationTier: "tier_2_bilateral_or_gateway_verified",
            disclosureLevel: "L3_aggregate_only",
            createdAtMs: nowMs,
            settledAtMs: nowMs,
            summary: "Private ZDR turn for owner1@example.com wos_user_owner_1",
            conservation: {
              grossInMsat: 0,
              settledPayeesMsat: 0,
              feeMsat: 0,
              buyerRefundMsat: 0,
              carriedForwardMsat: 0,
              grossInUsdMicros: 50_000,
              settledPayeesUsdMicros: 50_000,
              feeUsdMicros: 0,
              buyerRefundUsdMicros: 0,
              conserved: true
            },
            work: {
              workKind: "cloud_inference",
              primaryArtifactKey: null,
              artifactLabel: null
            },
            legs: [
              {
                direction: "debit",
                actorKey: "wos_user_owner_1",
                counterpartyActorKey: "acct_confidential_gateway",
                legDisclosureLevel: "L3_aggregate_only",
                role: "payer",
                shareBps: 10000,
                amountMsat: 0,
                amountSats: 0,
                amountUsdMicros: 50_000,
                status: "settled",
                workKind: "cloud_inference",
                artifactKey: null
              },
              {
                direction: "credit",
                actorKey: "acct_confidential_gateway",
                counterpartyActorKey: "wos_user_owner_1",
                legDisclosureLevel: "L3_aggregate_only",
                role: "platform",
                shareBps: 10000,
                amountMsat: 0,
                amountSats: 0,
                amountUsdMicros: 50_000,
                status: "settled",
                workKind: "cloud_inference",
                artifactKey: null
              }
            ],
            proofs: [
              {
                kind: "oa_credit_ledger_entry",
                ref: "debit_zdr_1",
                verifiedAtMs: nowMs
              }
            ]
          },
          {
            ownerAccountId: "wos_user_owner_1",
            isGatewayAcid: true,
            nowMs
          }
        )
      )

      // Public transaction detail for L1 scrubs all emails, WorkOS IDs, Stripe IDs, and BOLT11 strings
      const pubL1Res = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/transactions/${l1Rec.tx.txId}`)
      )
      assert.strictEqual(pubL1Res.status, 200)
      const pubL1Raw = await pubL1Res.text()
      assert.notInclude(pubL1Raw, "owner1@example.com")
      assert.notInclude(pubL1Raw, "wos_user_owner_1")
      assert.notInclude(pubL1Raw, "cus_stripeSecret99")
      assert.notInclude(pubL1Raw, "pi_intent88")
      assert.notInclude(pubL1Raw, "lnbc2500n1secret")
      assert.notInclude(pubL1Raw, "sealedMeta")

      // Public transaction detail and .md mirror for L3 MUST return 404
      const pubL3Json = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/transactions/${l3Rec.tx.txId}`)
      )
      assert.strictEqual(pubL3Json.status, 404)
      const pubL3Md = await handler(
        new Request(`${ORIGIN}/explorer/tx/${l3Rec.tx.txId}.md`)
      )
      assert.strictEqual(pubL3Md.status, 404)

      // Owner-authenticated /me/transactions decrypts sealed metadata for owner 1, NOT stranger 2
      const meOwnerRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/me/transactions`, {
          headers: { authorization: "Bearer oa_test_owner_1" }
        })
      )
      assert.strictEqual(meOwnerRes.status, 200)
      const meOwnerBody = (await meOwnerRes.json()) as {
        readonly items: ReadonlyArray<{
          readonly txId: string
          readonly unredacted: {
            readonly rawActorKeys: ReadonlyArray<string>
            readonly rawConservation: { readonly grossInUsdMicros: number }
          } | null
        }>
      }
      assert.strictEqual(meOwnerBody.items.length, 2)
      assert.isTrue(
        meOwnerBody.items.some(
          (i) =>
            (i.unredacted?.rawActorKeys ?? []).includes("wos_user_owner_1") &&
            i.unredacted?.rawConservation.grossInUsdMicros === 50_000
        )
      )

      const meStrangerRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/me/transactions`, {
          headers: { authorization: "Bearer oa_test_stranger_2" }
        })
      )
      assert.strictEqual(meStrangerRes.status, 200)
      const meStrangerBody = (await meStrangerRes.json()) as {
        readonly items: ReadonlyArray<unknown>
      }
      assert.strictEqual(meStrangerBody.items.length, 0)

      // Owner can redact L1 -> L2 via POST /api/v1/explorer/disclosure
      const discRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/disclosure`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer oa_test_owner_1"
          },
          body: JSON.stringify({
            schema: EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
            txId: l1Rec.tx.txId,
            legIdx: 1,
            targetDisclosureLevel: "L2_public_redacted",
            requestedAtMs: nowMs + 1_000,
            actorPubkeyHex: null
          })
        })
      )
      assert.strictEqual(discRes.status, 200)
      const discBody = (await discRes.json()) as { readonly tx: ExplorerTransactionV1 }
      assert.strictEqual(discBody.tx.disclosureLevel, "L2_public_redacted")
      assert.isNotNull(discBody.tx.amountBand)
      assert.isNull(discBody.tx.conservation)

      // Sovereign agent (< L0_public_full) downgrade is refused (403)
      const aliceRes = await handler(new Request(`${ORIGIN}/api/v1/explorer/actors/alice`))
      const aliceDetail = (await aliceRes.json()) as {
        readonly recentTransactions: ReadonlyArray<ExplorerTransactionV1>
      }
      const sovTxId = aliceDetail.recentTransactions[0]!.txId
      const sovDowngradeRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/disclosure`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer oa_test_owner_1"
          },
          body: JSON.stringify({
            schema: EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1,
            txId: sovTxId,
            legIdx: 0,
            targetDisclosureLevel: "L2_public_redacted",
            requestedAtMs: nowMs + 2_000,
            actorPubkeyHex: null
          })
        })
      )
      assert.strictEqual(sovDowngradeRes.status, 403)
    } finally {
      await dispose()
    }
  })

  it("enforces k >= 5 L3 rollup suppression, emits zero real-time L3 SSE frames, and serves DataflowGraph + .md mirrors", async () => {
    const { ledger, handler, dispose } = makeExplorerTestApp({ seedGenesis: true })
    const observedSse: Array<ExplorerSseEvent> = []
    const unsub = ledger.subscribeEvents((ev) => observedSse.push(ev))
    try {
      const epochStartMs = Date.parse("2026-12-22T15:00:00.000Z")

      const recordPrivateTurn = (idx: number) =>
        Effect.runPromise(
          ledger.recordTransaction(
            {
              settlementAnchorKey: `oa_credit:k_anon_turn_${idx}`,
              parentTxId: null,
              txKind: "cloud_inference_or_sponsored_turn",
              status: "settled",
              rail: "oa_usd_credits",
              primaryUnit: "usd_micros",
              realBitcoinMoved: false,
              verificationTier: "tier_2_bilateral_or_gateway_verified",
              disclosureLevel: "L3_aggregate_only",
              createdAtMs: epochStartMs + idx * 1_000,
              settledAtMs: epochStartMs + idx * 1_000,
              summary: `Confidential turn #${idx}`,
              conservation: {
                grossInMsat: 0,
                settledPayeesMsat: 0,
                feeMsat: 0,
                buyerRefundMsat: 0,
                carriedForwardMsat: 0,
                grossInUsdMicros: 10_000,
                settledPayeesUsdMicros: 10_000,
                feeUsdMicros: 0,
                buyerRefundUsdMicros: 0,
                conserved: true
              },
              work: {
                workKind: "cloud_inference",
                primaryArtifactKey: null,
                artifactLabel: null
              },
              legs: [
                {
                  direction: "debit",
                  actorKey: `acct_priv_${idx}`,
                  counterpartyActorKey: "acct_confidential_gateway",
                  legDisclosureLevel: "L3_aggregate_only",
                  role: "payer",
                  shareBps: 10000,
                  amountMsat: 0,
                  amountSats: 0,
                  amountUsdMicros: 10_000,
                  status: "settled",
                  workKind: "cloud_inference",
                  artifactKey: null
                },
                {
                  direction: "credit",
                  actorKey: "acct_confidential_gateway",
                  counterpartyActorKey: `acct_priv_${idx}`,
                  legDisclosureLevel: "L3_aggregate_only",
                  role: "platform",
                  shareBps: 10000,
                  amountMsat: 0,
                  amountSats: 0,
                  amountUsdMicros: 10_000,
                  status: "settled",
                  workKind: "cloud_inference",
                  artifactKey: null
                }
              ],
              proofs: [
                {
                  kind: "oa_credit_ledger_entry",
                  ref: `k_anon_${idx}`,
                  verifiedAtMs: epochStartMs + idx * 1_000
                }
              ]
            },
            { isGatewayAcid: true, nowMs: epochStartMs + idx * 1_000 }
          )
        )

      // Record 4 (< k=5) confidential L3 turns in the 15m window
      for (let i = 1; i < EXPLORER_MIN_K_ANONYMITY; i++) {
        await recordPrivateTurn(i)
      }
      assert.strictEqual(
        observedSse.filter(
          (e) => e.type === "explorer.tx.settled" && e.tx.disclosureLevel === "L3_aggregate_only"
        ).length,
        0,
        "zero real-time L3 SSE frames may be emitted"
      )

      const afterCloseSubK = await Effect.runPromise(
        ledger.flushClosedRollupEpochs(epochStartMs + 16 * 60 * 1_000)
      )
      assert.strictEqual(
        afterCloseSubK.filter((b) => b.privateRollupTxCount > 0).length,
        0,
        "k < 5 L3 bucket must remain suppressed even after 15m window closes"
      )

      // Record 5th confidential L3 turn in the same 15m window, then flush closed epoch
      await recordPrivateTurn(5)
      const afterCloseMetK = await Effect.runPromise(
        ledger.flushClosedRollupEpochs(epochStartMs + 16 * 60 * 1_000)
      )
      const published15m = afterCloseMetK.find(
        (b: ExplorerRollupBucket) => b.granularity === "15m" && b.isPrivateRollupPublished
      )
      assert.isDefined(published15m)
      assert.strictEqual(published15m!.privateRollupTxCount, 5)
      assert.strictEqual(published15m!.privateRollupUsdMicros, 50_000)
      assert.isTrue(observedSse.some((e) => e.type === "explorer.rollup.closed"))

      // Verify SSE HTTP endpoint (`GET /api/v1/explorer/stream?replay=3&once=1`)
      const sseRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/stream?replay=3&once=1`)
      )
      assert.strictEqual(sseRes.status, 200)
      assert.include(sseRes.headers.get("content-type") ?? "", "text/event-stream")
      const sseText = await sseRes.text()
      assert.include(sseText, ": explorer-stream-ready")
      assert.include(sseText, "event: explorer.tx.settled")
      assert.notInclude(sseText, "L3_aggregate_only")

      // Verify GET /api/v1/explorer/graph returns openagents.dataflow-graph.v1 + topology
      const graphRes = await handler(new Request(`${ORIGIN}/api/v1/explorer/graph?window=all`))
      assert.strictEqual(graphRes.status, 200)
      const graph = (await graphRes.json()) as {
        readonly window: string
        readonly dataflow: {
          readonly schemaVersion: string
          readonly units: ReadonlyArray<unknown>
          readonly links: ReadonlyArray<unknown>
        }
        readonly topology: {
          readonly nodes: ReadonlyArray<unknown>
          readonly edges: ReadonlyArray<unknown>
        }
      }
      assert.strictEqual(graph.dataflow.schemaVersion, "openagents.dataflow-graph.v1")
      assert.isAbove(graph.dataflow.units.length, 0)
      assert.isAtMost(graph.dataflow.units.length, 48)
      assert.isAtMost(graph.dataflow.links.length, 96)
      assert.isAbove(graph.topology.nodes.length, 0)

      // Verify Markdown mirrors: /explorer.md, /explorer/tx/:txId.md, /explorer/actor/dave.md, /explorer/artifact/:artifactKey.md
      const overviewMdRes = await handler(new Request(`${ORIGIN}/explorer.md`))
      assert.strictEqual(overviewMdRes.status, 200)
      assert.include(overviewMdRes.headers.get("content-type") ?? "", "text/markdown")
      const overviewMd = await overviewMdRes.text()
      assert.include(overviewMd, "# OpenAgents Transaction Explorer")
      assert.include(overviewMd, "/api/v1/explorer/transactions")

      const daveActorRes = await handler(new Request(`${ORIGIN}/api/v1/explorer/actors/dave`))
      const daveDetail = (await daveActorRes.json()) as {
        readonly recentTransactions: ReadonlyArray<ExplorerTransactionV1>
      }
      const sampleTx = daveDetail.recentTransactions.find((t) => t.work?.primaryArtifactKey)
      assert.isDefined(sampleTx)

      const txMdRes = await handler(new Request(`${ORIGIN}/explorer/tx/${sampleTx!.txId}.md`))
      assert.strictEqual(txMdRes.status, 200)
      assert.include(await txMdRes.text(), sampleTx!.settlementAnchorKey)

      const actorMdRes = await handler(new Request(`${ORIGIN}/explorer/actor/dave.md`))
      assert.strictEqual(actorMdRes.status, 200)
      assert.include(await actorMdRes.text(), "Dave")

      const artifactKey = sampleTx!.work!.primaryArtifactKey!
      const artifactJsonRes = await handler(
        new Request(`${ORIGIN}/api/v1/explorer/artifacts/${encodeURIComponent(artifactKey)}`)
      )
      assert.strictEqual(artifactJsonRes.status, 200)
      const artifactSummary = (await artifactJsonRes.json()) as ExplorerArtifactSummary
      assert.strictEqual(artifactSummary.artifactKey, artifactKey)

      const artifactMdRes = await handler(
        new Request(`${ORIGIN}/explorer/artifact/${encodeURIComponent(artifactKey)}.md`)
      )
      assert.strictEqual(artifactMdRes.status, 200)
      assert.include(await artifactMdRes.text(), artifactKey)
    } finally {
      unsub()
      await dispose()
    }
  })

  it.effect("wires Channel-1 (CreditLedger, PluginClearing, Swarm 5-role split) and Channel-4 (ExplorerRelayIngestor) cleanly", () =>
    Effect.gen(function* () {
      const explorer = ExplorerLedgerService.makeMemory({
        seedGenesis: false,
        blindSaltSecret: "ch1-salt",
        sealEncryptionSecret: "ch1-seal"
      })

      // 1. CreditLedgerService grant (L1) + ZDR account debit (L3)
      const creditLedger = CreditLedgerService.makeMemory({
        enforceBalance: true,
        explorerLedger: explorer
      })
      yield* creditLedger.grantCredits!({
        accountId: "wos_user_alice_web",
        grantId: "grant_stripe_001",
        amountMicros: 5_000_000,
        expiresAtMs: Date.now() + 86_400_000,
        grantType: "stripe_topup_v1",
        nowMs: 1_766_400_010_000
      })
      yield* creditLedger.updateAccountProfile!({
        accountId: "wos_user_alice_web",
        zdrPreferred: true,
        encryptionTier: "pro_tee"
      })
      yield* creditLedger.deduct({
        accountId: "wos_user_alice_web",
        amountMicros: 120_000,
        reason: "inference",
        model: "openagents/pq4a-confidential",
        turnId: "turn_zdr_001",
        inputTokens: 1000,
        outputTokens: 250,
        nowMs: 1_766_400_020_000
      })

      const ownerItems = yield* explorer.listOwnerTransactions({
        accountId: "wos_user_alice_web"
      })
      assert.strictEqual(ownerItems.length, 2)
      assert.isTrue(
        ownerItems.some((i) => i.publicTx.disclosureLevel === "L1_public_pseudonymous")
      )
      assert.isTrue(
        ownerItems.some((i) => i.publicTx.disclosureLevel === "L3_aggregate_only")
      )

      // 2. PluginClearingService X402 capability call + slash-delimited plugin artifact
      const clearing = PluginClearingService.makeMemory({
        defaultAccountBalanceUsdMicros: 10_000_000,
        creditLedger,
        explorerLedger: explorer
      })
      const settledX402 = yield* clearing.settleX402("wos_user_alice_web", {
        pluginId: "openagents/deep-research",
        releaseDigest: "d".repeat(64),
        requestDigest: "e".repeat(64),
        challengeHeader: 'X402 network="spark", amount_msat="4000", invoice="lnbc40n1test"',
        quotedMsat: 4_000,
        quotedUsdMicros: 4_000,
        maxCallMsat: 10_000,
        maxTurnUsdMicros: 100_000,
        authorPubkey: OTHER_PK,
        pricing: {
          mode: "per-call",
          priceMsat: 4_000,
          priceUsdMicros: 4_000,
          depShareBps: 0,
          platformShareBps: 1_000
        }
      })
      assert.isTrue(settledX402.approved)
      const pluginArtifact = yield* explorer.getArtifact("plugin:openagents/deep-research")
      assert.isNotNull(pluginArtifact)
      assert.strictEqual(pluginArtifact!.txCount, 1)

      // 3. makeSwarmDualLedgerSettler 5-role split + strike withholding
      const swarm = yield* makeSwarmDualLedgerSettler(creditLedger, {
        explorerLedger: explorer
      })
      const turnReceipt = yield* swarm.settleTurn({
        receiptId: "swarm_rcpt_001",
        buyerAccountId: "wos_user_alice_web",
        model: "openagents/pq4a",
        stages: [{ stageIdx: 0, operatorAccountId: "acct_worker_1", weightBytes: 1_000_000 }],
        coordinatorAccountId: "acct_coord_1",
        validatorAccountId: "acct_val_1",
        loraAuthorAccountId: "acct_lora_1",
        loraRoyaltyBps: 500,
        promptTokens: 800,
        cachedTokens: 0,
        completionTokens: 200,
        totalBuyerDebitMicros: 50_000,
        verdict: "pass",
        turnId: "swarm_turn_001"
      })
      assert.isTrue(turnReceipt.ok)

      const strikeReceipt = yield* swarm.settleTurn({
        receiptId: "swarm_rcpt_002",
        buyerAccountId: "wos_user_alice_web",
        model: "openagents/pq4a",
        stages: [{ stageIdx: 0, operatorAccountId: "acct_worker_1", weightBytes: 1_000_000 }],
        validatorAccountId: "acct_val_1",
        loraRoyaltyBps: 0,
        promptTokens: 500,
        cachedTokens: 0,
        completionTokens: 100,
        totalBuyerDebitMicros: 20_000,
        verdict: "strike",
        turnId: "swarm_turn_002"
      })
      assert.strictEqual(strikeReceipt.verdict, "strike")

      const pageAfterSwarm = yield* explorer.listTransactions({
        family: "modular_royalties",
        limit: 20
      })
      assert.isAtLeast(pageAfterSwarm.items.length, 3)

      // 4. Channel 4 ExplorerRelayIngestor: indexes 8 sovereign kinds across 6 relays, drops kind 38005, verifies BIP-340
      const ingestor = ExplorerRelayIngestor.make(explorer)
      assert.strictEqual(ingestor.getRelayUrls().length, DEFAULT_EXPLORER_SOVEREIGN_RELAYS.length)
      assert.strictEqual(EXPLORER_INDEXED_NOSTR_KINDS.length, 8)
      assert.notInclude(
        EXPLORER_INDEXED_NOSTR_KINDS as unknown as ReadonlyArray<number>,
        EXPLORER_FORBIDDEN_NIP_VAULT_KIND
      )

      const valid38004 = signNostrEvent(
        {
          created_at: 1_766_400_500,
          kind: 38004,
          tags: [["balance_sats", "925"]],
          content: JSON.stringify({ balance_sats: 925 })
        },
        SENDER_SK
      )
      const forbiddenVault = signNostrEvent(
        {
          created_at: 1_766_400_510,
          kind: EXPLORER_FORBIDDEN_NIP_VAULT_KIND,
          tags: [],
          content: "ciphertext_seed_share"
        },
        SENDER_SK
      )
      const forgedEvent = {
        ...valid38004,
        id: "f".repeat(64)
      }

      const pass = yield* ingestor.ingestRawEvents(
        "wss://offchain.pub",
        [valid38004, forbiddenVault, forgedEvent],
        1_766_400_600_000
      )
      assert.strictEqual(pass.eventsReceived, 3)
      assert.strictEqual(pass.eventsAdmitted, 1)
      assert.strictEqual(pass.droppedNipVaultCount, 1)
      assert.strictEqual(pass.rejectedInvalidSigCount, 1)

      const cursor = yield* explorer.getIngestionCursor("relay:wss://offchain.pub")
      assert.isNotNull(cursor)
      assert.strictEqual(cursor!.lastEventCreatedAtSec, 1_766_400_500)
    })
  )

  it("enforces static sealed-metadata boundary in check-architecture.mjs", async () => {
    // @ts-expect-error .mjs script module has no .d.ts
    const archMod = (await import("../../scripts/check-architecture.mjs")) as {
      readonly auditExplorerSealedMetaBoundary: (
        relPath: string,
        content: string
      ) => ReadonlyArray<string>
    }
    assert.deepStrictEqual(
      archMod.auditExplorerSealedMetaBoundary(
        "src/server/explorer/ExplorerLedgerService.ts",
        'const q = "explorer:listOwnerSealedMetaInternal"'
      ),
      []
    )
    const violations = archMod.auditExplorerSealedMetaBoundary(
      "src/server/routes/explorerRoutes.ts",
      'const leaked = convex.query("explorerTransactionSealedMeta", {})'
    )
    assert.strictEqual(violations.length, 1)
    assert.include(violations[0]!, "explorer sealed-meta boundary violation")
  })
})
