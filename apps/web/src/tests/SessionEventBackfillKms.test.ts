import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import {
  conversationsListHasVaultV2Ciphertext,
  hydrateConvexConversationsIfEncrypted,
  projectWorkspaceDocHasVaultV2Ciphertext
} from "../client/services/kmsHydrationBridge.ts"
import {
  InMemoryTenantDekStore,
  LocalDevKmsAdapter,
  type KmsProvider
} from "../server/crypto/CloudKmsProvider.ts"
import { makeEncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import {
  conversationsTable,
  turnEventsTable,
  turnsTable
} from "../server/db/index.ts"
import type {
  ConversationSqlDoc,
  TurnEventSqlDoc,
  TurnSqlDoc
} from "../server/domains/d2-d3-e2ee-conversations/conversationAccessSql.ts"
import {
  bootMigratedEffuseDeps,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "../server/domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import { EventStoreError, SessionEventStore } from "../server/SessionEventStore.ts"
import {
  computeAccountSessionHydrationDigest,
  runSessionEventsKmsBackfill
} from "../server/sessionEventBackfill.ts"

const EXAMPLE_KEK =
  "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK =
  "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"
const OA3E_SAMPLE = "T0EzRQMAAAABBBBBCCCCCDDDDDEEEEEFFFFF"

const makeSimulatedCloudKms = (
  seed: string
): {
  readonly local: LocalDevKmsAdapter
  readonly provider: KmsProvider
} => {
  const local = new LocalDevKmsAdapter({ seed })
  return {
    local,
    provider: {
      providerKind: "gcp_kms",
      wrapDek: (res, dek) => local.wrapDek(res, dek),
      unwrapDek: (res, wrapped) => local.unwrapDek(res, wrapped),
      verifyKeyAccess: (res) => local.verifyKeyAccess(res)
    }
  }
}

describe("SessionEventBackfillKms", () => {
  it("backfills legacy plaintext conversations, turns, and turn_events in Effuse SQL to oa_v2 idempotently with 100% lossless hydration and skips E2EE rows", async () => {
    const dekStore = new InMemoryTenantDekStore()
    const { provider: kms } = makeSimulatedCloudKms("backfill-test-seed-1")
    const makeKeySvc = () =>
      makeEncryptionKeyService({
        store: dekStore,
        kmsProvider: kms,
        defaultKeyResource: EXAMPLE_KEK
      })

    const { db, blobRegistry, closeAll } = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          // Seed 1: Legacy plaintext Pro Cloud conversation with turns, snapshots, and events
          yield* upsertCatalogDoc<ConversationSqlDoc>(
            db,
            conversationsTable,
            {
              _id: "doc_conv_legacy",
              accountId: "acct_chris",
              externalId: "conv_legacy_1",
              revision: 7,
              title: "Legacy Architecture Planning Chat",
              triageSummary: "Investigating KMS envelope encryption",
              blockedQuestion: "Should we backfill older threads?",
              sourceDevice: "web",
              workspace: "/Users/chris/work/openagents",
              pinned: true,
              archived: false,
              lastEventSeq: 2,
              createdMs: 1_700_000_000_000,
              updatedMs: 1_700_000_050_000
            },
            1_700_000_000_000
          )

          yield* upsertCatalogDoc<TurnSqlDoc>(
            db,
            turnsTable,
            {
              _id: "doc_turn_legacy_1",
              accountId: "acct_chris",
              turnId: "turn_legacy_1",
              conversationId: "conv_legacy_1",
              ordinal: 1,
              operation: "turn_legacy_1",
              digest: "sha_turn_legacy_1",
              state: 2,
              stopRequested: false,
              request: {
                task: "Design AES-256-GCM envelope encryption with Cloud KMS",
                cwd: "/Users/chris/work/openagents",
                model: "google/gemini-4-neon"
              },
              snapshot: {
                resumeAttempts: 1,
                lastResumeAtMs: 1_700_000_010_000,
                lastResumeReason: "worker_restart_resume",
                workspace: {
                  version: 1,
                  capturedAtMs: 1_700_000_020_000,
                  reason: "periodic",
                  repos: [
                    {
                      dir: "/Users/chris/work/openagents",
                      branch: "main",
                      headSha: "abc1234",
                      patch: "diff --git a/secret.ts b/secret.ts\n+const ok = true\n",
                      untrackedFiles: [{ path: "notes.txt", content: "draft notes" }]
                    }
                  ]
                },
                gitCheckpoint: {
                  ref: "refs/openagents/checkpoints/turn_legacy_1",
                  capturedAtMs: 1_700_000_025_000,
                  status: "ready",
                  source: "cloud_sandbox",
                  repos: [
                    {
                      dir: "/Users/chris/work/openagents",
                      ref: "refs/openagents/checkpoints/turn_legacy_1",
                      commitSha: "def5678",
                      headSha: "abc1234",
                      branch: "main"
                    }
                  ],
                  error: ""
                }
              },
              checkpointRef: "refs/openagents/checkpoints/turn_legacy_1",
              model: "google/gemini-4-neon",
              compute: "cloud",
              costMsat: 0,
              workspace: "/Users/chris/work/openagents",
              stopReason: "end_turn",
              error: "transient retry warning",
              createdMs: 1_700_000_001_000,
              updatedMs: 1_700_000_040_000
            },
            1_700_000_001_000
          )

          yield* upsertCatalogDoc<TurnEventSqlDoc>(
            db,
            turnEventsTable,
            {
              _id: "doc_ev_1",
              accountId: "acct_chris",
              conversationId: "conv_legacy_1",
              turnId: "turn_legacy_1",
              sequence: 1,
              kind: "user_message",
              text: "Design AES-256-GCM envelope encryption with Cloud KMS",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "cloud",
              model: "google/gemini-4-neon",
              costMsat: 1000,
              sourceDevice: "web",
              workspace: "/Users/chris/work/openagents",
              usage: null,
              stopReason: "",
              createdMs: 1_700_000_002_000
            },
            1_700_000_002_000
          )

          yield* upsertCatalogDoc<TurnEventSqlDoc>(
            db,
            turnEventsTable,
            {
              _id: "doc_ev_2",
              accountId: "acct_chris",
              conversationId: "conv_legacy_1",
              turnId: "turn_legacy_1",
              sequence: 2,
              kind: "tool_call",
              text: "EditingVaultCryptoV2",
              toolId: "tool_1",
              toolName: "edit_file",
              toolArgs: JSON.stringify({ path: "VaultCryptoV2.ts", secretNote: "confidential" }),
              diff: "--- a/VaultCryptoV2.ts\n+++ b/VaultCryptoV2.ts\n@@ -1 +1 @@\n+sealed\n",
              failed: false,
              approvalStatus: "",
              compute: "cloud",
              model: "google/gemini-4-neon",
              costMsat: 2000,
              sourceDevice: "web",
              workspace: "/Users/chris/work/openagents",
              usage: null,
              stopReason: "",
              createdMs: 1_700_000_005_000
            },
            1_700_000_005_000
          )

          // Seed 2: Opaque E2EE PQ conversation (MUST NOT be touched)
          yield* upsertCatalogDoc<ConversationSqlDoc>(
            db,
            conversationsTable,
            {
              _id: "doc_conv_e2ee",
              accountId: "acct_chris",
              externalId: "conv_e2ee_1",
              revision: 1,
              title: "",
              encryptionTier: "e2ee_pq",
              keyEpoch: 1,
              ciphertextEnvelope: OA3E_SAMPLE,
              sourceDevice: "desktop",
              workspace: "",
              pinned: false,
              archived: false,
              lastEventSeq: 0,
              createdMs: 1_700_000_100_000,
              updatedMs: 1_700_000_100_000
            },
            1_700_000_100_000
          )
        })
      )

      // 1. Capture pre-backfill hydration digest
      const preDigest = await Effect.runPromise(
        computeAccountSessionHydrationDigest({
          db,
          blobRegistry,
          encryptionService: makeKeySvc(),
          accountId: "acct_chris"
        })
      )
      assert.strictEqual(preDigest.conversationCount, 2)
      assert.strictEqual(preDigest.totalTurns, 1)
      assert.strictEqual(preDigest.totalEvents, 2)

      // 2. Dry-run reports exact counts without mutating raw SQL rows
      const dryStats = await Effect.runPromise(
        runSessionEventsKmsBackfill({
          db,
          blobRegistry,
          encryptionService: makeKeySvc(),
          accountId: "acct_chris",
          dryRun: true,
          pageSize: 1,
          patchBatchSize: 1
        })
      )
      assert.strictEqual(dryStats.conversationsScanned, 2)
      assert.strictEqual(dryStats.conversationsSkippedE2ee, 1)
      assert.strictEqual(dryStats.conversationsNeedingBackfill, 1)
      assert.strictEqual(dryStats.conversationsPatched, 0)
      assert.strictEqual(dryStats.turnsNeedingBackfill, 1)
      assert.strictEqual(dryStats.turnsPatched, 0)
      assert.strictEqual(dryStats.eventsNeedingBackfill, 2)
      assert.strictEqual(dryStats.eventsPatched, 0)

      const dryRawConv = await Effect.runPromise(
        queryFirstCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          "WHERE external_id = ?",
          ["conv_legacy_1"]
        )
      )
      assert.strictEqual(dryRawConv?.title, "Legacy Architecture Planning Chat")

      // 3. Live backfill encrypts all Pro Cloud fields to oa_v2: and preserves timestamps & revisions
      const liveStats = await Effect.runPromise(
        runSessionEventsKmsBackfill({
          db,
          blobRegistry,
          encryptionService: makeKeySvc(),
          accountId: "acct_chris",
          dryRun: false,
          pageSize: 1,
          patchBatchSize: 1
        })
      )
      assert.strictEqual(liveStats.conversationsPatched, 1)
      assert.strictEqual(liveStats.turnsPatched, 1)
      assert.strictEqual(liveStats.eventsPatched, 2)
      assert.strictEqual(liveStats.conversationsSkippedE2ee, 1)

      const rawConv = (await Effect.runPromise(
        queryFirstCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          "WHERE external_id = ?",
          ["conv_legacy_1"]
        )
      ))!
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.title))
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.triageSummary))
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.blockedQuestion))
      assert.strictEqual(rawConv.updatedMs, 1_700_000_050_000)
      assert.strictEqual(rawConv.revision, 7)
      assert.strictEqual(rawConv.lastEventSeq, 2)

      const rawTurn = (await Effect.runPromise(
        queryFirstCatalogDoc<TurnSqlDoc>(db, turnsTable, "WHERE turn_id = ?", ["turn_legacy_1"])
      ))!
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.request.task))
      assert.strictEqual(rawTurn.request.cwd, "")
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.workspace))
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.error))
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.lastResumeReason))
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.workspace?.repos[0]?.patch))
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.gitCheckpoint?.error))
      assert.strictEqual(rawTurn.updatedMs, 1_700_000_040_000)

      const rawEvents = await Effect.runPromise(
        queryCatalogDocs<TurnEventSqlDoc>(
          db,
          turnEventsTable,
          "WHERE conversation_id = ? ORDER BY sequence ASC",
          ["conv_legacy_1"]
        )
      )
      const rawEv1 = rawEvents[0]!
      const rawEv2 = rawEvents[1]!
      assert.isTrue(isVaultCryptoV2Envelope(rawEv1.text))
      assert.isTrue(isVaultCryptoV2Envelope(rawEv2.text))
      assert.isTrue(isVaultCryptoV2Envelope(rawEv2.toolArgs))
      assert.isTrue(isVaultCryptoV2Envelope(rawEv2.diff))

      // E2EE row untouched
      const rawE2ee = (await Effect.runPromise(
        queryFirstCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          "WHERE external_id = ?",
          ["conv_e2ee_1"]
        )
      ))!
      assert.strictEqual(rawE2ee.ciphertextEnvelope, OA3E_SAMPLE)

      // 4. Cold-instance hydration matches pre-backfill SHA-256 digest 100%
      const postDigest = await Effect.runPromise(
        computeAccountSessionHydrationDigest({
          db,
          blobRegistry,
          encryptionService: makeKeySvc(),
          accountId: "acct_chris"
        })
      )
      assert.strictEqual(postDigest.overallSha256, preDigest.overallSha256)
      assert.deepStrictEqual(postDigest.perConversationSha256, preDigest.perConversationSha256)

      // Also check direct SessionEventStore.makeEffuseDb read values explicitly
      const store = SessionEventStore.makeEffuseDb({
        db,
        blobRegistry,
        encryptionService: makeKeySvc()
      })
      const hydratedConv = await Effect.runPromise(
        store.getConversation("acct_chris", "conv_legacy_1")
      )
      assert.strictEqual(hydratedConv?.title, "Legacy Architecture Planning Chat")
      assert.strictEqual(hydratedConv?.triageSummary, "Investigating KMS envelope encryption")
      assert.strictEqual(hydratedConv?.blockedQuestion, "Should we backfill older threads?")

      const hydratedTurns = await Effect.runPromise(
        store.listTurns("acct_chris", "conv_legacy_1")
      )
      assert.strictEqual(
        hydratedTurns[0]?.request.task,
        "Design AES-256-GCM envelope encryption with Cloud KMS"
      )
      assert.strictEqual(hydratedTurns[0]?.request.cwd, "/Users/chris/work/openagents")
      assert.strictEqual(hydratedTurns[0]?.snapshot.workspace?.repos[0]?.headSha, "abc1234")
      assert.strictEqual(hydratedTurns[0]?.snapshot.gitCheckpoint?.repos[0]?.commitSha, "def5678")
      assert.strictEqual(hydratedTurns[0]?.error, "transient retry warning")

      // 5. Re-running backfill is a 0-write idempotent no-op
      const secondRun = await Effect.runPromise(
        runSessionEventsKmsBackfill({
          db,
          blobRegistry,
          encryptionService: makeKeySvc(),
          accountId: "acct_chris",
          dryRun: false
        })
      )
      assert.strictEqual(secondRun.conversationsAlreadySealed, 1)
      assert.strictEqual(secondRun.conversationsNeedingBackfill, 0)
      assert.strictEqual(secondRun.conversationsPatched, 0)
      assert.strictEqual(secondRun.turnsAlreadySealed, 1)
      assert.strictEqual(secondRun.turnsPatched, 0)
      assert.strictEqual(secondRun.eventsAlreadySealed, 2)
      assert.strictEqual(secondRun.eventsPatched, 0)
    } finally {
      await Effect.runPromise(closeAll)
    }
  })

  it("handles disabled Team CMEK (423 Locked) cleanly during multi-tenant SQL backfill and enforces strict mode when requested", async () => {
    const dekStore = new InMemoryTenantDekStore()
    const { local: localKms, provider: kms } = makeSimulatedCloudKms("cmek-backfill-seed")
    const keySvc = makeEncryptionKeyService({
      store: dekStore,
      kmsProvider: kms,
      defaultKeyResource: EXAMPLE_KEK
    })

    await Effect.runPromise(
      keySvc.registerTeamCmk({
        teamId: "team_locked",
        kmsProvider: "gcp_kms",
        kmsKeyResource: EXAMPLE_CMEK
      })
    )
    localKms.disableKey(EXAMPLE_CMEK)
    await Effect.runPromise(keySvc.evictTeamDeks("team_locked"))

    const { db, blobRegistry, closeAll } = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )
    try {
      await Effect.runPromise(
        upsertCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          {
            _id: "doc_team_locked",
            accountId: "acct_member",
            externalId: "conv_team_locked",
            teamId: "team_locked",
            revision: 1,
            title: "Locked Team Thread",
            sourceDevice: "web",
            workspace: "",
            pinned: false,
            archived: false,
            lastEventSeq: 0,
            createdMs: 1000,
            updatedMs: 1000
          },
          1000
        )
      )

      const nonStrict = await Effect.runPromise(
        runSessionEventsKmsBackfill({
          db,
          blobRegistry,
          encryptionService: keySvc,
          dryRun: false
        })
      )
      assert.strictEqual(nonStrict.conversationsSkippedCmekLocked, 1)
      assert.strictEqual(nonStrict.conversationsPatched, 0)

      const strictExit = await Effect.runPromiseExit(
        runSessionEventsKmsBackfill({
          db,
          blobRegistry,
          encryptionService: keySvc,
          dryRun: false,
          strict: true
        })
      )
      assert.isTrue(Exit.isFailure(strictExit))
      if (Exit.isFailure(strictExit)) {
        const err = Cause.squash(strictExit.cause) as EventStoreError
        assert.strictEqual(err.status, 423)
      }
    } finally {
      await Effect.runPromise(closeAll)
    }
  })

  it("detects oa_v2 ciphertext in kmsHydrationBridge and hydrates encrypted conversations", async () => {
    const rawStored = {
      id: "conv_proj_thread_1",
      title: "oa_v2:k1:team:t1:conversations:c1:title:AAAA:BBBB",
      triageSummary: "oa_v2:k1:team:t1:conversations:c1:triageSummary:AAAA:BBBB",
      blockedQuestion: "oa_v2:k1:team:t1:conversations:c1:blockedQuestion:AAAA:BBBB"
    }

    assert.isTrue(conversationsListHasVaultV2Ciphertext([rawStored]))
    assert.isTrue(projectWorkspaceDocHasVaultV2Ciphertext({ threads: [rawStored] }))

    const origFetch = globalThis.fetch
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            conversations: [
              {
                id: "conv_proj_thread_1",
                title: "Confidential Roadmap Thread",
                triageSummary: "Awaiting KMS verification",
                blockedQuestion: "Approve prod deploy?"
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )) as typeof fetch

      const hydratedList = await hydrateConvexConversationsIfEncrypted([rawStored], 50)
      assert.strictEqual(hydratedList[0]?.title, "Confidential Roadmap Thread")
      assert.strictEqual(hydratedList[0]?.triageSummary, "Awaiting KMS verification")
      assert.strictEqual(hydratedList[0]?.blockedQuestion, "Approve prod deploy?")
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
