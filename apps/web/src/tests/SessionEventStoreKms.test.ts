import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import {
  CmekUnavailableError,
  LocalDevKmsAdapter,
  type KmsProvider
} from "../server/crypto/CloudKmsProvider.ts"
import { makeEncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import {
  conversationsTable,
  teamMembersTable,
  teamsTable,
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

const EXAMPLE_KEK =
  "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK =
  "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"

const makeSimulatedCloudKmsProvider = (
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

const extractFailure = <E>(exit: Exit.Exit<unknown, E>): E | null => {
  if (!Exit.isFailure(exit)) return null
  return Cause.squash(exit.cause) as E
}

describe("Step 1: SessionEventStore VaultCryptoV2 / Cloud KMS & Team CMEK At-Rest Encryption", () => {
  it("envelope-encrypts conversations.{title,triageSummary,blockedQuestion}, turns.{request,snapshot}, and turn_events.{text,toolArgs,diff} as oa_v2: in Effuse SQL with zero stored plaintext, preserves legacy plaintext & e2ee_pq OA3E rows, and fails closed 423 Locked when Team CMEK is unavailable", async () => {
    const { local: localKms, provider: cloudKms } = makeSimulatedCloudKmsProvider(
      "session-event-store-kms-test"
    )
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: cloudKms,
      defaultKeyResource: EXAMPLE_KEK
    })
    const { db, blobRegistry, closeAll } = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )

    try {
      const store = SessionEventStore.makeEffuseDb({
        db,
        blobRegistry,
        encryptionService
      })

      const accountId = "acct_session_owner"
      const teamId = "team_cmek_enterprise"

      // Seed team + owner membership + legacy plaintext conversation/turn/event directly in SQL
      const legacyTitleSentinel = "LEGACY_CONV_TITLE_PLAIN_4401"
      const legacyMsgSentinel = "LEGACY_TURN_EVENT_PLAIN_4402"
      const legacyTaskSentinel = "LEGACY_TURN_TASK_PLAIN_4403"

      await Effect.runPromise(
        Effect.gen(function* () {
          yield* upsertCatalogDoc(
            db,
            teamsTable,
            {
              teamId,
              name: "CMEK Enterprise",
              slug: "cmek-enterprise",
              plan: "enterprise",
              status: "active",
              ownerAccountId: accountId,
              createdMs: 900,
              updatedMs: 900
            },
            900
          )
          yield* upsertCatalogDoc(
            db,
            teamMembersTable,
            {
              teamId,
              accountId,
              role: "owner",
              joinedMs: 900,
              updatedMs: 900
            },
            900
          )
          yield* upsertCatalogDoc<ConversationSqlDoc>(
            db,
            conversationsTable,
            {
              accountId,
              externalId: "conv_legacy_plain",
              teamId,
              revision: 1,
              title: legacyTitleSentinel,
              triageSummary: "LEGACY_TRIAGE_SUMMARY_4404",
              blockedQuestion: "LEGACY_BLOCKED_Q_4405",
              sourceDevice: "web",
              workspace: "/work/legacy",
              pinned: false,
              archived: false,
              lastEventSeq: 1,
              createdMs: 1000,
              updatedMs: 1000
            },
            1000
          )
          yield* upsertCatalogDoc<TurnSqlDoc>(
            db,
            turnsTable,
            {
              accountId,
              turnId: "turn_legacy_plain",
              conversationId: "conv_legacy_plain",
              ordinal: 1,
              operation: "turn_legacy_plain",
              digest: "sha_legacy",
              state: 3,
              stopRequested: false,
              request: { task: legacyTaskSentinel, cwd: "/work/legacy" },
              snapshot: { resumeAttempts: 0 },
              model: "google/gemini-4-neon",
              compute: "sandbox",
              costMsat: 0,
              workspace: "/work/legacy",
              stopReason: "finished",
              error: "",
              createdMs: 1000,
              updatedMs: 1000
            },
            1000
          )
          yield* upsertCatalogDoc<TurnEventSqlDoc>(
            db,
            turnEventsTable,
            {
              accountId,
              conversationId: "conv_legacy_plain",
              turnId: "turn_legacy_plain",
              sequence: 1,
              kind: "completed",
              text: legacyMsgSentinel,
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/work/legacy",
              usage: null,
              stopReason: "finished",
              createdMs: 1000
            },
            1000
          )
        })
      )

      // 2. Register Team CMEK & write a new Pro Cloud (pro_cloud_cmek) conversation, turn, checkpoints, and events
      await Effect.runPromise(
        encryptionService.registerTeamCmk({
          teamId,
          kmsKeyResource: EXAMPLE_CMEK,
          kmsProvider: "gcp_kms"
        })
      )

      const titleSentinel = "CONFIDENTIAL_CONV_TITLE_8811"
      const triageSentinel = "CONFIDENTIAL_TRIAGE_SUMMARY_8812"
      const questionSentinel = "CONFIDENTIAL_BLOCKED_QUESTION_8813"
      const taskSentinel = "CONFIDENTIAL_DURABLE_TURN_PROMPT_8814"
      const cwdSentinel = "/Users/alice/confidential-repo-8815"
      const setupSentinel = "CONFIDENTIAL_SETUP_TOKEN=xyz_8816"
      const patchSentinel = "+const SECRET_LOGIC_8817 = true;"
      const untrackedSentinel = "UNTRACKED_FILE_BODY_8818"
      const gitBranchSentinel = "feat/confidential-branch-8819"
      const eventTextSentinel = "CONFIDENTIAL_AGENT_RESPONSE_8820"
      const toolArgsSentinel = '{"path":"/secret/file_8821.ts"}'
      const diffSentinel = "@@ -1 +1 @@\n+DIFF_SENTINEL_8822"

      const createdConv = await Effect.runPromise(
        store.createConversation(accountId, {
          id: "conv_cmek_encrypted",
          teamId,
          title: titleSentinel,
          triageSummary: triageSentinel,
          blockedQuestion: questionSentinel,
          encryptionTier: "pro_cloud_cmek"
        })
      )
      assert.strictEqual(createdConv.title, titleSentinel)
      assert.strictEqual(createdConv.triageSummary, triageSentinel)
      assert.strictEqual(createdConv.blockedQuestion, questionSentinel)

      const updatedTitleSentinel = "CONFIDENTIAL_CONV_TITLE_UPDATED_8823"
      const updatedConv = await Effect.runPromise(
        store.updateConversationMeta(accountId, "conv_cmek_encrypted", {
          title: updatedTitleSentinel,
          triageSummary: triageSentinel,
          blockedQuestion: questionSentinel
        })
      )
      assert.strictEqual(updatedConv.title, updatedTitleSentinel)

      const turnRec = await Effect.runPromise(
        store.recordTurnStart(accountId, {
          id: "turn_cmek_01",
          conversation: "conv_cmek_encrypted",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          request: {
            task: taskSentinel,
            cwd: cwdSentinel,
            setupCommand: setupSentinel,
            providerAccountId: "managed:google",
            repos: [{ slug: "org/secret-repo", dir: "secret-repo" }]
          }
        })
      )
      assert.strictEqual(turnRec.request.task, taskSentinel)
      assert.strictEqual(turnRec.request.cwd, cwdSentinel)
      assert.strictEqual(turnRec.request.setupCommand, setupSentinel)

      await Effect.runPromise(
        store.saveTurnCheckpoint(accountId, "turn_cmek_01", {
          version: 1,
          capturedAtMs: 2000,
          reason: "periodic",
          repos: [
            {
              dir: cwdSentinel,
              branch: gitBranchSentinel,
              headSha: "deadbeef1234",
              patch: patchSentinel,
              untrackedFiles: [{ path: "notes.txt", content: untrackedSentinel }]
            }
          ]
        })
      )

      await Effect.runPromise(
        store.saveTurnGitCheckpoint(
          accountId,
          "turn_cmek_01",
          "refs/oa/checkpoints/turn_cmek_01",
          {
            ref: "refs/oa/checkpoints/turn_cmek_01",
            capturedAtMs: 2100,
            status: "ready",
            source: "cloud_sandbox",
            repos: [
              {
                dir: cwdSentinel,
                ref: "refs/oa/checkpoints/turn_cmek_01",
                commitSha: "cafebabe5678",
                headSha: "deadbeef1234",
                branch: gitBranchSentinel
              }
            ]
          }
        )
      )

      const appendedEv = await Effect.runPromise(
        store.appendEvent(accountId, {
          conversation: "conv_cmek_encrypted",
          turn: "turn_cmek_01",
          compute: "sandbox",
          model: "google/gemini-4-neon",
          event: {
            kind: "tool_call",
            text: eventTextSentinel,
            toolId: "call_1",
            toolName: "Edit",
            toolArgs: toolArgsSentinel,
            diff: diffSentinel
          }
        })
      )
      assert.strictEqual(appendedEv.text, eventTextSentinel)
      assert.strictEqual(appendedEv.toolArgs, toolArgsSentinel)
      assert.strictEqual(appendedEv.diff, diffSentinel)

      await Effect.runPromise(
        store.applySync(accountId, {
          operation: "sync_op_cmek_1",
          conversation: "conv_cmek_encrypted",
          turn: "turn_cmek_01",
          compute: "sandbox",
          events: [
            { kind: "text_delta", text: "Part A: " },
            { kind: "text_delta", text: `${eventTextSentinel} Part B` }
          ]
        })
      )

      // 3. VERIFY ZERO PLAINTEXT IN RAW SQL ROWS
      const rawConv = (await Effect.runPromise(
        queryFirstCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          "WHERE external_id = ?",
          ["conv_cmek_encrypted"]
        )
      ))!
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.title))
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.triageSummary))
      assert.isTrue(isVaultCryptoV2Envelope(rawConv.blockedQuestion))
      const rawConvDump = JSON.stringify(rawConv)
      assert.notInclude(rawConvDump, titleSentinel)
      assert.notInclude(rawConvDump, updatedTitleSentinel)
      assert.notInclude(rawConvDump, triageSentinel)
      assert.notInclude(rawConvDump, questionSentinel)

      const rawTurn = (await Effect.runPromise(
        queryFirstCatalogDoc<TurnSqlDoc>(db, turnsTable, "WHERE turn_id = ?", ["turn_cmek_01"])
      ))!
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.request.task))
      assert.strictEqual(rawTurn.request.cwd, "")
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.workspace?.repos[0]?.patch))
      assert.isTrue(isVaultCryptoV2Envelope(rawTurn.snapshot.gitCheckpoint?.error))
      const rawTurnDump = JSON.stringify(rawTurn)
      assert.notInclude(rawTurnDump, taskSentinel)
      assert.notInclude(rawTurnDump, cwdSentinel)
      assert.notInclude(rawTurnDump, setupSentinel)
      assert.notInclude(rawTurnDump, patchSentinel)
      assert.notInclude(rawTurnDump, untrackedSentinel)
      assert.notInclude(rawTurnDump, gitBranchSentinel)

      const rawEvs = await Effect.runPromise(
        queryCatalogDocs<TurnEventSqlDoc>(
          db,
          turnEventsTable,
          "WHERE conversation_id = ? ORDER BY sequence ASC",
          ["conv_cmek_encrypted"]
        )
      )
      assert.strictEqual(rawEvs.length, 2)
      for (const rev of rawEvs) {
        if (rev.text.length > 0) assert.isTrue(isVaultCryptoV2Envelope(rev.text))
        if (rev.toolArgs.length > 0) assert.isTrue(isVaultCryptoV2Envelope(rev.toolArgs))
        if (rev.diff.length > 0) assert.isTrue(isVaultCryptoV2Envelope(rev.diff))
      }
      const rawEvsDump = JSON.stringify(rawEvs)
      assert.notInclude(rawEvsDump, eventTextSentinel)
      assert.notInclude(rawEvsDump, toolArgsSentinel)
      assert.notInclude(rawEvsDump, diffSentinel)

      // 4. LOSSLESS READ DECRYPTION + LEGACY PLAINTEXT HYDRATION
      const readConv = await Effect.runPromise(
        store.getConversation(accountId, "conv_cmek_encrypted")
      )
      assert.isNotNull(readConv)
      assert.strictEqual(readConv!.title, updatedTitleSentinel)
      assert.strictEqual(readConv!.triageSummary, triageSentinel)
      assert.strictEqual(readConv!.blockedQuestion, questionSentinel)

      const readTurn = await Effect.runPromise(
        store.getLatestTurn(accountId, "conv_cmek_encrypted")
      )
      assert.isNotNull(readTurn)
      assert.strictEqual(readTurn!.request.task, taskSentinel)
      assert.strictEqual(readTurn!.request.cwd, cwdSentinel)
      assert.strictEqual(readTurn!.request.setupCommand, setupSentinel)
      assert.strictEqual(readTurn!.request.repos?.[0]?.slug, "org/secret-repo")
      assert.strictEqual(readTurn!.snapshot.workspace?.repos[0]?.patch, patchSentinel)
      assert.strictEqual(
        readTurn!.snapshot.workspace?.repos[0]?.untrackedFiles[0]?.content,
        untrackedSentinel
      )
      assert.strictEqual(readTurn!.snapshot.gitCheckpoint?.repos[0]?.branch, gitBranchSentinel)

      const readEvs = await Effect.runPromise(store.listEvents(accountId, "conv_cmek_encrypted"))
      assert.strictEqual(readEvs.length, 2)
      assert.strictEqual(readEvs[0]!.text, eventTextSentinel)
      assert.strictEqual(readEvs[0]!.toolArgs, toolArgsSentinel)
      assert.strictEqual(readEvs[0]!.diff, diffSentinel)
      assert.strictEqual(readEvs[1]!.text, `Part A: ${eventTextSentinel} Part B`)

      const readLegacyConv = await Effect.runPromise(
        store.getConversation(accountId, "conv_legacy_plain")
      )
      assert.strictEqual(readLegacyConv?.title, legacyTitleSentinel)
      const readLegacyTurn = await Effect.runPromise(
        store.getLatestTurn(accountId, "conv_legacy_plain")
      )
      assert.strictEqual(readLegacyTurn?.request.task, legacyTaskSentinel)
      const readLegacyEvs = await Effect.runPromise(
        store.listEvents(accountId, "conv_legacy_plain")
      )
      assert.strictEqual(readLegacyEvs[0]?.text, legacyMsgSentinel)

      // 5. e2ee_pq OA3E OPAQUE ENVELOPES STAY UNTOUCHED (NEVER DOUBLE-ENCRYPTED)
      const opaqueOa3eEnvelope = "T0EzRQMCAQAAAAAAAAAA"
      await Effect.runPromise(
        store.createConversation(accountId, {
          id: "conv_e2ee_pq",
          teamId,
          title: "",
          encryptionTier: "e2ee_pq",
          keyEpoch: 1,
          ciphertextEnvelope: opaqueOa3eEnvelope,
          deviceId: "dev_mac_01"
        })
      )
      await Effect.runPromise(
        store.appendEvent(accountId, {
          conversation: "conv_e2ee_pq",
          turn: "turn_e2ee_01",
          compute: "local",
          costMsat: 0,
          event: {
            kind: "user_message",
            text: "",
            encryptionTier: "e2ee_pq",
            keyEpoch: 1,
            ciphertextEnvelope: opaqueOa3eEnvelope,
            deviceId: "dev_mac_01",
            deviceOpSeq: 1
          }
        })
      )
      const rawE2eeConv = (await Effect.runPromise(
        queryFirstCatalogDoc<ConversationSqlDoc>(
          db,
          conversationsTable,
          "WHERE external_id = ?",
          ["conv_e2ee_pq"]
        )
      ))!
      assert.strictEqual(rawE2eeConv.encryptionTier, "e2ee_pq")
      assert.strictEqual(rawE2eeConv.ciphertextEnvelope, opaqueOa3eEnvelope)
      assert.isFalse(isVaultCryptoV2Envelope(rawE2eeConv.ciphertextEnvelope))
      const rawE2eeEvs = await Effect.runPromise(
        queryCatalogDocs<TurnEventSqlDoc>(
          db,
          turnEventsTable,
          "WHERE conversation_id = ? ORDER BY sequence ASC",
          ["conv_e2ee_pq"]
        )
      )
      assert.strictEqual(rawE2eeEvs[0]!.ciphertextEnvelope, opaqueOa3eEnvelope)
      assert.strictEqual(rawE2eeEvs[0]!.text, "")

      // 6. CMEK UNAVAILABLE + DEK EVICTION -> 423 LOCKED FAIL-CLOSED
      localKms.disableKey(EXAMPLE_CMEK)
      await Effect.runPromise(encryptionService.evictTeamDeks(teamId))

      const lockedConvExit = await Effect.runPromiseExit(
        store.getConversation(accountId, "conv_cmek_encrypted")
      )
      const lockedConvErr = extractFailure(lockedConvExit)
      assert.instanceOf(lockedConvErr, EventStoreError)
      assert.strictEqual(lockedConvErr!.status, 423)
      assert.strictEqual(lockedConvErr!.code, "cmk_unavailable")
      assert.instanceOf(lockedConvErr!.cause, CmekUnavailableError)

      const lockedEvsExit = await Effect.runPromiseExit(
        store.listEvents(accountId, "conv_cmek_encrypted")
      )
      const lockedEvsErr = extractFailure(lockedEvsExit)
      assert.instanceOf(lockedEvsErr, EventStoreError)
      assert.strictEqual(lockedEvsErr!.status, 423)

      const lockedTurnExit = await Effect.runPromiseExit(
        store.getLatestTurn(accountId, "conv_cmek_encrypted")
      )
      const lockedTurnErr = extractFailure(lockedTurnExit)
      assert.instanceOf(lockedTurnErr, EventStoreError)
      assert.strictEqual(lockedTurnErr!.status, 423)

      const legacyWhileLocked = await Effect.runPromise(
        store.getConversation(accountId, "conv_legacy_plain")
      )
      assert.strictEqual(legacyWhileLocked?.title, legacyTitleSentinel)

      localKms.enableKey(EXAMPLE_CMEK)
      const recoveredConv = await Effect.runPromise(
        store.getConversation(accountId, "conv_cmek_encrypted")
      )
      assert.strictEqual(recoveredConv?.title, updatedTitleSentinel)
    } finally {
      await Effect.runPromise(closeAll)
    }
  })

  it("encrypts account-scoped SessionEventStore memory records under Cloud KMS and exposes oa_v2: in raw inspection", async () => {
    const { provider } = makeSimulatedCloudKmsProvider("session-memory-cloud-kms")
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: provider,
      defaultKeyResource: EXAMPLE_KEK
    })
    const store = await Effect.runPromise(SessionEventStore.makeMemoryEffect({ encryptionService }))

    const acct = "acct_personal_pro"
    const secretTitle = "PERSONAL_PRO_TITLE_5501"
    const secretMsg = "PERSONAL_PRO_MSG_5502"
    const secretPrompt = "PERSONAL_PRO_PROMPT_5503"

    await Effect.runPromise(
      store.createConversation(acct, {
        id: "conv_mem_kms",
        title: secretTitle,
        triageSummary: "PERSONAL_SUMMARY_5504",
        blockedQuestion: "PERSONAL_QUESTION_5505"
      })
    )
    await Effect.runPromise(
      store.recordTurnStart(acct, {
        id: "turn_mem_01",
        conversation: "conv_mem_kms",
        request: { task: secretPrompt, cwd: "/Users/pro/repo" }
      })
    )
    await Effect.runPromise(
      store.appendEvent(acct, {
        conversation: "conv_mem_kms",
        turn: "turn_mem_01",
        event: { kind: "user_message", text: secretMsg }
      })
    )

    const raw = await Effect.runPromise(store.getRawStoredForInspection!(acct, "conv_mem_kms"))
    assert.isNotNull(raw.conversation)
    assert.isTrue(isVaultCryptoV2Envelope(raw.conversation!.title))
    assert.isTrue(isVaultCryptoV2Envelope(raw.conversation!.triageSummary))
    assert.isTrue(isVaultCryptoV2Envelope(raw.conversation!.blockedQuestion))
    assert.isTrue(isVaultCryptoV2Envelope(raw.turns[0]!.request.task))
    assert.isTrue(isVaultCryptoV2Envelope(raw.events[0]!.text))
    const rawDump = JSON.stringify(raw)
    assert.notInclude(rawDump, secretTitle)
    assert.notInclude(rawDump, secretMsg)
    assert.notInclude(rawDump, secretPrompt)

    const snap = await Effect.runPromise(store.getConversationSnapshot!(acct, "conv_mem_kms"))
    assert.isNotNull(snap)
    assert.strictEqual(snap!.conversation.title, secretTitle)
    assert.isTrue(snap!.snapshot.messages.some((m) => m.text.includes(secretMsg)))
  })
})
