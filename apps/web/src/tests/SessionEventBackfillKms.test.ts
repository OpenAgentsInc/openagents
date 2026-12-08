import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import {
  InMemoryTenantDekStore,
  LocalDevKmsAdapter,
  type KmsProvider
} from "../server/crypto/CloudKmsProvider.ts"
import { makeEncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { EventStoreError, SessionEventStore } from "../server/SessionEventStore.ts"
import {
  computeAccountSessionHydrationDigest,
  runSessionEventsKmsBackfill,
  type BackfillConvexConversationRow,
  type BackfillConvexTurnEventRow,
  type BackfillConvexTurnRow
} from "../server/sessionEventBackfill.ts"
import {
  conversationsListHasVaultV2Ciphertext,
  hydrateConvexConversationsIfEncrypted,
  projectWorkspaceDocHasVaultV2Ciphertext
} from "../client/services/kmsHydrationBridge.ts"

const EXAMPLE_KEK = "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK = "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"
const OA3E_SAMPLE = "T0EzRQMAAAABBBBBCCCCCDDDDDEEEEEFFFFF"

const makeSimulatedCloudKms = (seed: string): {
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

const makeBackfillMockConvex = () => {
  const conversations = new Map<string, BackfillConvexConversationRow>()
  const turns = new Map<string, BackfillConvexTurnRow>()
  const events = new Map<string, BackfillConvexTurnEventRow>()

  const paginateArray = <T>(
    items: ReadonlyArray<T>,
    cursor: unknown,
    limitRaw: unknown
  ) => {
    const start = typeof cursor === "string" && cursor.length > 0 ? Number(cursor) : 0
    const limit = typeof limitRaw === "number" && limitRaw > 0 ? Math.floor(limitRaw) : 50
    const page = items.slice(start, start + limit)
    const nextIdx = start + page.length
    const isDone = nextIdx >= items.length
    return {
      page,
      isDone,
      continueCursor: isDone ? "" : String(nextIdx)
    }
  }

  const client: ConvexAdminClientApi = {
    url: "https://mock-backfill.convex.local",
    query: <T>(pathName: string, args?: Record<string, unknown>) => {
      if (pathName === "snapshots:getConversationInternal") {
        const ext = String(args?.["externalId"] ?? "")
        const found = [...conversations.values()].find((c) => c.externalId === ext) ?? null
        return Effect.succeed(found as unknown as T)
      }
      if (pathName === "snapshots:listConversationsInternal") {
        const accountId = String(args?.["accountId"] ?? "")
        const teamId = typeof args?.["teamId"] === "string" ? args["teamId"] : ""
        const rows = [...conversations.values()].filter((c) =>
          teamId ? c.teamId === teamId : c.accountId === accountId && !c.teamId
        )
        return Effect.succeed(rows as unknown as T)
      }
      if (pathName === "snapshots:listTurnsInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const rows = [...turns.values()]
          .filter((t) => t.conversationId === convId)
          .sort((a, b) => a.ordinal - b.ordinal)
        return Effect.succeed(rows as unknown as T)
      }
      if (pathName === "snapshots:listEventsInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const afterSeq = Number(args?.["afterSeq"] ?? 0)
        const limit = Number(args?.["limit"] ?? 512)
        const rows = [...events.values()]
          .filter((e) => e.conversationId === convId && e.sequence > afterSeq)
          .sort((a, b) => a.sequence - b.sequence)
          .slice(0, limit)
        return Effect.succeed(rows as unknown as T)
      }
      if (pathName === "encryptionKeys:listConversationsPageForBackfillInternal") {
        const accountId = typeof args?.["accountId"] === "string" ? args["accountId"] : ""
        const externalId = typeof args?.["externalId"] === "string" ? args["externalId"] : ""
        const filtered = [...conversations.values()].filter(
          (c) =>
            (accountId.length === 0 || c.accountId === accountId) &&
            (externalId.length === 0 || c.externalId === externalId)
        )
        return Effect.succeed(
          paginateArray(filtered, args?.["cursor"], args?.["limit"]) as unknown as T
        )
      }
      if (pathName === "encryptionKeys:listTurnsPageForBackfillInternal") {
        const accountId = String(args?.["accountId"] ?? "")
        const convId = String(args?.["conversationId"] ?? "")
        const filtered = [...turns.values()]
          .filter((t) => t.accountId === accountId && t.conversationId === convId)
          .sort((a, b) => a.ordinal - b.ordinal)
        return Effect.succeed(
          paginateArray(filtered, args?.["cursor"], args?.["limit"]) as unknown as T
        )
      }
      if (pathName === "encryptionKeys:listTurnEventsPageForBackfillInternal") {
        const accountId = String(args?.["accountId"] ?? "")
        const convId = String(args?.["conversationId"] ?? "")
        const filtered = [...events.values()]
          .filter((e) => e.accountId === accountId && e.conversationId === convId)
          .sort((a, b) => a.sequence - b.sequence)
        return Effect.succeed(
          paginateArray(filtered, args?.["cursor"], args?.["limit"]) as unknown as T
        )
      }
      if (pathName === "projects:getInternal") {
        return Effect.succeed({
          projectId: String(args?.["projectId"] ?? "proj_1"),
          accountId: String(args?.["accountId"] ?? "acct_owner"),
          teamId: "team_alpha",
          name: "Alpha",
          slug: "alpha"
        } as unknown as T)
      }
      if (pathName === "projectWorkspace:getWorkspaceInternal") {
        const projectId = String(args?.["projectId"] ?? "proj_1")
        const projThreads = [...conversations.values()].filter((c) => c.projectId === projectId)
        return Effect.succeed({
          project: {
            projectId,
            accountId: String(args?.["accountId"] ?? "acct_owner"),
            teamId: "team_alpha",
            name: "Alpha",
            slug: "alpha",
            description: "",
            visibility: "private",
            githubRepo: "",
            repos: [],
            defaultBranch: "main",
            environmentId: "env_openagents_default",
            defaultModel: "",
            memoryMarkdown: "",
            archived: false,
            createdMs: 1000,
            updatedMs: 1000
          },
          coordinatorConversationId: "coord_1",
          threads: projThreads,
          pullRequests: [],
          libraryItems: [],
          routines: [],
          connectors: [],
          activity: [],
          totalTurns: 1
        } as unknown as T)
      }
      return Effect.succeed(null as unknown as T)
    },
    mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
      if (pathName === "encryptionKeys:patchConversationBackfillInternal") {
        const docId = String(args?.["docId"] ?? "")
        const existing = conversations.get(docId)
        if (!existing) {
          return Effect.succeed({ patched: false, skippedReason: "not_found" } as unknown as T)
        }
        if (
          args?.["expectedTitle"] !== undefined &&
          existing.title !== args["expectedTitle"]
        ) {
          return Effect.succeed({ patched: false, skippedReason: "cas" } as unknown as T)
        }
        conversations.set(docId, {
          ...existing,
          ...(typeof args?.["title"] === "string" ? { title: args["title"] } : {}),
          ...(typeof args?.["triageSummary"] === "string"
            ? { triageSummary: args["triageSummary"] }
            : {}),
          ...(typeof args?.["blockedQuestion"] === "string"
            ? { blockedQuestion: args["blockedQuestion"] }
            : {})
        })
        return Effect.succeed({ patched: true } as unknown as T)
      }
      if (pathName === "encryptionKeys:patchTurnsBackfillBatchInternal") {
        const patches = (args?.["patches"] as ReadonlyArray<Record<string, unknown>>) ?? []
        let patchedCount = 0
        const skippedTurnIds: Array<string> = []
        for (const p of patches) {
          const docId = String(p["docId"] ?? "")
          const existing = turns.get(docId)
          if (!existing || existing.updatedMs !== Number(p["expectedUpdatedMs"])) {
            skippedTurnIds.push(String(p["turnId"] ?? ""))
            continue
          }
          turns.set(docId, {
            ...existing,
            ...(p["request"] !== undefined
              ? { request: p["request"] as BackfillConvexTurnRow["request"] }
              : {}),
            ...(typeof p["workspace"] === "string" ? { workspace: p["workspace"] } : {}),
            ...(p["snapshot"] !== undefined
              ? { snapshot: p["snapshot"] as BackfillConvexTurnRow["snapshot"] }
              : {}),
            ...(typeof p["error"] === "string" ? { error: p["error"] } : {})
          })
          patchedCount += 1
        }
        return Effect.succeed({ patchedCount, skippedTurnIds } as unknown as T)
      }
      if (pathName === "encryptionKeys:patchTurnEventsBackfillBatchInternal") {
        const patches = (args?.["patches"] as ReadonlyArray<Record<string, unknown>>) ?? []
        let patchedCount = 0
        const skippedSequences: Array<number> = []
        for (const p of patches) {
          const docId = String(p["docId"] ?? "")
          const existing = events.get(docId)
          if (!existing) {
            skippedSequences.push(Number(p["sequence"] ?? 0))
            continue
          }
          events.set(docId, {
            ...existing,
            ...(typeof p["text"] === "string" ? { text: p["text"] } : {}),
            ...(typeof p["toolArgs"] === "string" ? { toolArgs: p["toolArgs"] } : {}),
            ...(typeof p["diff"] === "string" ? { diff: p["diff"] } : {})
          })
          patchedCount += 1
        }
        return Effect.succeed({ patchedCount, skippedSequences } as unknown as T)
      }
      if (pathName === "projectWorkspace:spawnThreadInternal") {
        const ext = String(args?.["externalId"] ?? "conv_spawned")
        const row: BackfillConvexConversationRow = {
          _id: `doc_${ext}`,
          accountId: String(args?.["accountId"] ?? "acct_owner"),
          externalId: ext,
          projectId: String(args?.["projectId"] ?? "proj_1"),
          teamId: "team_alpha",
          revision: 1,
          title: String(args?.["title"] ?? ""),
          ...(typeof args?.["triageSummary"] === "string"
            ? { triageSummary: args["triageSummary"] }
            : {}),
          ...(typeof args?.["blockedQuestion"] === "string"
            ? { blockedQuestion: args["blockedQuestion"] }
            : {}),
          sourceDevice: "web",
          workspace: "/workspace",
          pinned: false,
          archived: false,
          lastEventSeq: 1,
          createdMs: 2000,
          updatedMs: 2000
        }
        conversations.set(row._id, row)
        return Effect.succeed(row as unknown as T)
      }
      return Effect.succeed(null as unknown as T)
    },
    action: <T>() => Effect.succeed(null as unknown as T),
    watchDesktopExec: () => Effect.succeed(null)
  }

  return { client, conversations, turns, events }
}

describe("SessionEventBackfillKms", () => {
  it("backfills legacy plaintext conversations, turns, and turnEvents to oa_v2 idempotently with 100% lossless hydration and skips E2EE rows", async () => {
    const dekStore = new InMemoryTenantDekStore()
    const { provider: kms } = makeSimulatedCloudKms("backfill-test-seed-1")
    const makeKeySvc = () =>
      makeEncryptionKeyService({
        store: dekStore,
        kmsProvider: kms,
        defaultKeyResource: EXAMPLE_KEK
      })

    const mock = makeBackfillMockConvex()

    // Seed 1: Legacy plaintext Pro Cloud conversation with turns, snapshots, and events
    mock.conversations.set("doc_conv_legacy", {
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
    })

    mock.turns.set("doc_turn_legacy_1", {
      _id: "doc_turn_legacy_1",
      accountId: "acct_chris",
      turnId: "turn_legacy_1",
      conversationId: "conv_legacy_1",
      ordinal: 1,
      state: 2,
      stopRequested: false,
      request: {
        task: "Design AES-256-GCM envelope encryption with Cloud KMS",
        cwd: "/Users/chris/work/openagents",
        model: "claude-opus-4-6"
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
      model: "claude-opus-4-6",
      compute: "cloud",
      workspace: "/Users/chris/work/openagents",
      stopReason: "end_turn",
      error: "transient retry warning",
      createdMs: 1_700_000_001_000,
      updatedMs: 1_700_000_040_000
    })

    mock.events.set("doc_ev_1", {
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
      model: "claude-opus-4-6",
      costMsat: 1000,
      sourceDevice: "web",
      workspace: "/Users/chris/work/openagents",
      usage: null,
      stopReason: "",
      createdMs: 1_700_000_002_000
    })

    mock.events.set("doc_ev_2", {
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
      model: "claude-opus-4-6",
      costMsat: 2000,
      sourceDevice: "web",
      workspace: "/Users/chris/work/openagents",
      usage: null,
      stopReason: "",
      createdMs: 1_700_000_005_000
    })

    // Seed 2: Opaque E2EE PQ conversation (MUST NOT be touched)
    mock.conversations.set("doc_conv_e2ee", {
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
    })

    // 1. Capture pre-backfill hydration digest
    const preDigest = await Effect.runPromise(
      computeAccountSessionHydrationDigest({
        client: mock.client,
        encryptionService: makeKeySvc(),
        accountId: "acct_chris"
      })
    )
    assert.strictEqual(preDigest.conversationCount, 2)
    assert.strictEqual(preDigest.totalTurns, 1)
    assert.strictEqual(preDigest.totalEvents, 2)

    // 2. Dry-run reports exact counts without mutating raw Convex rows
    const dryStats = await Effect.runPromise(
      runSessionEventsKmsBackfill({
        client: mock.client,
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
    assert.strictEqual(
      mock.conversations.get("doc_conv_legacy")!.title,
      "Legacy Architecture Planning Chat"
    )

    // 3. Live backfill encrypts all Pro Cloud fields to oa_v2: and preserves timestamps & revisions
    const liveStats = await Effect.runPromise(
      runSessionEventsKmsBackfill({
        client: mock.client,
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

    const rawConv = mock.conversations.get("doc_conv_legacy")!
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.title))
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.triageSummary))
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.blockedQuestion))
    assert.strictEqual(rawConv.updatedMs, 1_700_000_050_000)
    assert.strictEqual(rawConv.revision, 7)
    assert.strictEqual(rawConv.lastEventSeq, 2)

    const rawTurn = mock.turns.get("doc_turn_legacy_1")!
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.request.task))
    assert.strictEqual(rawTurn.request.cwd, "")
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.workspace))
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.error))
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.lastResumeReason))
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.workspace?.repos[0]?.patch))
    assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.gitCheckpoint?.error))
    assert.strictEqual(rawTurn.updatedMs, 1_700_000_040_000)

    const rawEv1 = mock.events.get("doc_ev_1")!
    const rawEv2 = mock.events.get("doc_ev_2")!
    assert.isTrue(isVaultCryptoV2Envelope(rawEv1.text))
    assert.isTrue(isVaultCryptoV2Envelope(rawEv2.text))
    assert.isTrue(isVaultCryptoV2Envelope(rawEv2.toolArgs))
    assert.isTrue(isVaultCryptoV2Envelope(rawEv2.diff))

    // E2EE row untouched
    assert.strictEqual(
      mock.conversations.get("doc_conv_e2ee")!.ciphertextEnvelope,
      OA3E_SAMPLE
    )

    // 4. Cold-instance hydration matches pre-backfill SHA-256 digest 100%
    const postDigest = await Effect.runPromise(
      computeAccountSessionHydrationDigest({
        client: mock.client,
        encryptionService: makeKeySvc(),
        accountId: "acct_chris"
      })
    )
    assert.strictEqual(postDigest.overallSha256, preDigest.overallSha256)
    assert.deepStrictEqual(
      postDigest.perConversationSha256,
      preDigest.perConversationSha256
    )

    // Also check direct SessionEventStore read values explicitly
    const store = SessionEventStore.makeConvex(mock.client, {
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
    assert.strictEqual(
      hydratedTurns[0]?.snapshot.workspace?.repos[0]?.headSha,
      "abc1234"
    )
    assert.strictEqual(
      hydratedTurns[0]?.snapshot.gitCheckpoint?.repos[0]?.commitSha,
      "def5678"
    )
    assert.strictEqual(hydratedTurns[0]?.error, "transient retry warning")

    // 5. Re-running backfill is a 0-write idempotent no-op
    const secondRun = await Effect.runPromise(
      runSessionEventsKmsBackfill({
        client: mock.client,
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
  })

  it("handles disabled Team CMEK (423 Locked) cleanly during multi-tenant backfill and enforces strict mode when requested", async () => {
    const dekStore = new InMemoryTenantDekStore()
    const { local: localKms, provider: kms } = makeSimulatedCloudKms("cmek-backfill-seed")
    const keySvc = makeEncryptionKeyService({
      store: dekStore,
      kmsProvider: kms,
      defaultKeyResource: EXAMPLE_KEK
    })

    // Register active team CMEK first, then disable the customer KMS key
    await Effect.runPromise(
      keySvc.registerTeamCmk({
        teamId: "team_locked",
        kmsProvider: "gcp_kms",
        kmsKeyResource: EXAMPLE_CMEK
      })
    )
    localKms.disableKey(EXAMPLE_CMEK)
    await Effect.runPromise(keySvc.evictTeamDeks("team_locked"))

    const mock = makeBackfillMockConvex()
    mock.conversations.set("doc_team_locked", {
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
    })

    const nonStrict = await Effect.runPromise(
      runSessionEventsKmsBackfill({
        client: mock.client,
        encryptionService: keySvc,
        dryRun: false
      })
    )
    assert.strictEqual(nonStrict.conversationsSkippedCmekLocked, 1)
    assert.strictEqual(nonStrict.conversationsPatched, 0)

    const strictExit = await Effect.runPromiseExit(
      runSessionEventsKmsBackfill({
        client: mock.client,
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
  })

  it("encrypts and decrypts ProjectWorkspaceStore threads and detects oa_v2 in kmsHydrationBridge", async () => {
    const dekStore = new InMemoryTenantDekStore()
    const { provider: kms } = makeSimulatedCloudKms("proj-ws-seed")
    const keySvc = makeEncryptionKeyService({
      store: dekStore,
      kmsProvider: kms,
      defaultKeyResource: EXAMPLE_KEK
    })
    const mock = makeBackfillMockConvex()
    const wsStore = ProjectWorkspaceStore.makeConvex(mock.client, {
      encryptionService: keySvc
    })

    const spawned = await Effect.runPromise(
      wsStore.spawnThread("acct_owner", "proj_1", {
        externalId: "conv_proj_thread_1",
        title: "Confidential Roadmap Thread",
        triageSummary: "Awaiting KMS verification",
        blockedQuestion: "Approve prod deploy?"
      })
    )
    assert.strictEqual(spawned.title, "Confidential Roadmap Thread")
    assert.strictEqual(spawned.triageSummary, "Awaiting KMS verification")
    assert.strictEqual(spawned.blockedQuestion, "Approve prod deploy?")

    const rawStored = mock.conversations.get("doc_conv_proj_thread_1")!
    assert.isTrue(isVaultCryptoV2Envelope(rawStored.title))
    assert.isTrue(isVaultCryptoV2Envelope(rawStored.triageSummary))
    assert.isTrue(isVaultCryptoV2Envelope(rawStored.blockedQuestion))

    assert.isTrue(conversationsListHasVaultV2Ciphertext([rawStored]))
    assert.isTrue(projectWorkspaceDocHasVaultV2Ciphertext({ threads: [rawStored] }))

    const bundle = await Effect.runPromise(wsStore.getWorkspace("acct_owner", "proj_1"))
    assert.strictEqual(bundle?.threads.length, 1)
    assert.strictEqual(bundle?.threads[0]?.title, "Confidential Roadmap Thread")
    assert.strictEqual(bundle?.threads[0]?.triageSummary, "Awaiting KMS verification")
    assert.strictEqual(bundle?.threads[0]?.blockedQuestion, "Approve prod deploy?")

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
