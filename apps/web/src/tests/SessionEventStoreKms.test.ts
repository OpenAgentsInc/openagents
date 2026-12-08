import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import {
  CmekUnavailableError,
  LocalDevKmsAdapter,
  type KmsProvider
} from "../server/crypto/CloudKmsProvider.ts"
import { makeEncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { EventStoreError, SessionEventStore } from "../server/SessionEventStore.ts"
import type {
  ConvexConversationDoc,
  ConvexTurnDoc,
  ConvexTurnEventDoc
} from "../server/sessionEventConvex.ts"

const EXAMPLE_KEK = "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK = "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"

const makeSimulatedCloudKmsProvider = (seed: string): {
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

const makeMockConvexSessionBackend = () => {
  const conversations = new Map<string, ConvexConversationDoc>()
  const turns = new Map<string, ConvexTurnDoc>()
  const eventsByConv = new Map<string, Array<ConvexTurnEventDoc>>()

  const client: ConvexAdminClientApi = {
    url: "https://mock.convex.local",
    query: <T>(pathName: string, args?: Record<string, unknown>) => {
      if (pathName === "snapshots:getConversationInternal") {
        const ext = String(args?.["externalId"] ?? "")
        return Effect.succeed((conversations.get(ext) ?? null) as unknown as T)
      }
      if (pathName === "snapshots:listConversationsInternal") {
        const teamId = typeof args?.["teamId"] === "string" ? args["teamId"] : ""
        const accountId = String(args?.["accountId"] ?? "")
        const rows = [...conversations.values()].filter((c) =>
          teamId ? c.teamId === teamId : c.accountId === accountId && !c.teamId
        )
        return Effect.succeed(rows as unknown as T)
      }
      if (pathName === "snapshots:listEventsInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const afterSeq = Number(args?.["afterSeq"] ?? 0)
        const list = (eventsByConv.get(convId) ?? []).filter((e) => e.sequence > afterSeq)
        return Effect.succeed(list as unknown as T)
      }
      if (pathName === "snapshots:getTurnInternal") {
        const turnId = String(args?.["turnId"] ?? "")
        return Effect.succeed((turns.get(turnId) ?? null) as unknown as T)
      }
      if (pathName === "snapshots:getLatestTurnInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const matching = [...turns.values()]
          .filter((t) => t.conversationId === convId)
          .sort((a, b) => b.ordinal - a.ordinal)
        return Effect.succeed((matching[0] ?? null) as unknown as T)
      }
      if (pathName === "snapshots:listTurnsInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const matching = [...turns.values()]
          .filter((t) => t.conversationId === convId)
          .sort((a, b) => a.ordinal - b.ordinal)
        return Effect.succeed(matching as unknown as T)
      }
      return Effect.succeed(null as unknown as T)
    },
    mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
      const now = Date.now()
      if (pathName === "snapshots:ensureConversationInternal") {
        const ext = String(args?.["externalId"] ?? "")
        const existing = conversations.get(ext)
        if (existing) return Effect.succeed(existing as unknown as T)
        const created: ConvexConversationDoc = {
          accountId: String(args?.["accountId"] ?? ""),
          externalId: ext,
          revision: 1,
          title: String(args?.["title"] ?? ""),
          ...(typeof args?.["triageSummary"] === "string"
            ? { triageSummary: args["triageSummary"] }
            : {}),
          ...(typeof args?.["blockedQuestion"] === "string"
            ? { blockedQuestion: args["blockedQuestion"] }
            : {}),
          ...(typeof args?.["encryptionTier"] === "string"
            ? { encryptionTier: args["encryptionTier"] as ConvexConversationDoc["encryptionTier"] }
            : {}),
          ...(typeof args?.["keyEpoch"] === "number" ? { keyEpoch: args["keyEpoch"] } : {}),
          ...(typeof args?.["ciphertextEnvelope"] === "string"
            ? { ciphertextEnvelope: args["ciphertextEnvelope"] }
            : {}),
          ...(typeof args?.["deviceId"] === "string" ? { deviceId: args["deviceId"] } : {}),
          sourceDevice: String(args?.["sourceDevice"] ?? "web"),
          workspace: String(args?.["workspace"] ?? ""),
          ...(typeof args?.["teamId"] === "string" ? { teamId: args["teamId"] } : {}),
          ...(typeof args?.["projectId"] === "string" ? { projectId: args["projectId"] } : {}),
          pinned: false,
          archived: false,
          lastEventSeq: 0,
          createdMs: now,
          updatedMs: now
        }
        conversations.set(ext, created)
        return Effect.succeed(created as unknown as T)
      }
      if (pathName === "snapshots:updateConversationMetaInternal") {
        const ext = String(args?.["externalId"] ?? "")
        const existing = conversations.get(ext)
        if (!existing) return Effect.succeed(null as unknown as T)
        const updated: ConvexConversationDoc = {
          ...existing,
          revision: existing.revision + 1,
          ...(typeof args?.["title"] === "string" ? { title: args["title"] } : {}),
          ...(args?.["triageSummary"] === null
            ? { triageSummary: undefined }
            : typeof args?.["triageSummary"] === "string"
              ? { triageSummary: args["triageSummary"] }
              : {}),
          ...(args?.["blockedQuestion"] === null
            ? { blockedQuestion: undefined }
            : typeof args?.["blockedQuestion"] === "string"
              ? { blockedQuestion: args["blockedQuestion"] }
              : {}),
          updatedMs: now
        }
        conversations.set(ext, updated)
        return Effect.succeed(updated as unknown as T)
      }
      if (pathName === "snapshots:appendEventInternal") {
        const convId = String(args?.["conversationId"] ?? "")
        const list = eventsByConv.get(convId) ?? []
        const seq = list.length + 1
        const doc: ConvexTurnEventDoc = {
          accountId: String(args?.["accountId"] ?? ""),
          conversationId: convId,
          turnId: String(args?.["turnId"] ?? ""),
          sequence: seq,
          kind: (args?.["kind"] as ConvexTurnEventDoc["kind"]) ?? "text_delta",
          text: String(args?.["text"] ?? ""),
          toolId: String(args?.["toolId"] ?? ""),
          toolName: String(args?.["toolName"] ?? ""),
          toolArgs: String(args?.["toolArgs"] ?? ""),
          diff: String(args?.["diff"] ?? ""),
          failed: Boolean(args?.["failed"]),
          approvalStatus: (args?.["approvalStatus"] as ConvexTurnEventDoc["approvalStatus"]) ?? "",
          compute: String(args?.["compute"] ?? "cloud"),
          model: String(args?.["model"] ?? ""),
          costMsat: Number(args?.["costMsat"] ?? 0),
          sourceDevice: String(args?.["sourceDevice"] ?? "web"),
          workspace: String(args?.["workspace"] ?? ""),
          usage: (args?.["usage"] as ConvexTurnEventDoc["usage"]) ?? null,
          stopReason: String(args?.["stopReason"] ?? ""),
          ...(typeof args?.["encryptionTier"] === "string"
            ? { encryptionTier: args["encryptionTier"] as ConvexTurnEventDoc["encryptionTier"] }
            : {}),
          ...(typeof args?.["keyEpoch"] === "number" ? { keyEpoch: args["keyEpoch"] } : {}),
          ...(typeof args?.["ciphertextEnvelope"] === "string"
            ? { ciphertextEnvelope: args["ciphertextEnvelope"] }
            : {}),
          ...(typeof args?.["deviceId"] === "string" ? { deviceId: args["deviceId"] } : {}),
          ...(typeof args?.["deviceOpSeq"] === "number" ? { deviceOpSeq: args["deviceOpSeq"] } : {}),
          createdMs: Number(args?.["createdMs"] ?? now)
        }
        list.push(doc)
        eventsByConv.set(convId, list)
        const existingConv = conversations.get(convId)
        if (existingConv) {
          conversations.set(convId, { ...existingConv, lastEventSeq: seq, updatedMs: now })
        }
        return Effect.succeed(doc as unknown as T)
      }
      if (pathName === "snapshots:applySyncInternal") {
        const convId = String(args?.["conversation"] ?? "")
        const turnId = String(args?.["turn"] ?? "")
        const accountId = String(args?.["accountId"] ?? "")
        let conv = conversations.get(convId)
        if (!conv) {
          conv = {
            accountId,
            externalId: convId,
            revision: 1,
            title: String(args?.["title"] ?? ""),
            sourceDevice: String(args?.["sourceDevice"] ?? "web"),
            workspace: String(args?.["workspace"] ?? ""),
            ...(typeof args?.["encryptionTier"] === "string"
              ? { encryptionTier: args["encryptionTier"] as ConvexConversationDoc["encryptionTier"] }
              : {}),
            ...(typeof args?.["ciphertextEnvelope"] === "string"
              ? { ciphertextEnvelope: args["ciphertextEnvelope"] }
              : {}),
            pinned: false,
            archived: false,
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          }
        } else if (typeof args?.["title"] === "string") {
          conv = { ...conv, title: args["title"], revision: conv.revision + 1 }
        }
        const list = eventsByConv.get(convId) ?? []
        const rawEvs = (args?.["events"] as ReadonlyArray<Record<string, unknown>> | undefined) ?? []
        const inserted: Array<ConvexTurnEventDoc> = []
        for (const ev of rawEvs) {
          const seq = list.length + 1
          const doc: ConvexTurnEventDoc = {
            accountId: conv.accountId,
            conversationId: convId,
            turnId,
            sequence: seq,
            kind: (ev["kind"] as ConvexTurnEventDoc["kind"]) ?? "text_delta",
            text: String(ev["text"] ?? ""),
            toolId: String(ev["toolId"] ?? ""),
            toolName: String(ev["toolName"] ?? ""),
            toolArgs: String(ev["toolArgs"] ?? ""),
            diff: String(ev["diff"] ?? ""),
            failed: Boolean(ev["failed"]),
            approvalStatus: (ev["approvalStatus"] as ConvexTurnEventDoc["approvalStatus"]) ?? "",
            compute: String(args?.["compute"] ?? "cloud"),
            model: String(args?.["model"] ?? ""),
            costMsat: Number(ev["costMsat"] ?? args?.["costMsat"] ?? 0),
            sourceDevice: String(args?.["sourceDevice"] ?? "web"),
            workspace: String(args?.["workspace"] ?? ""),
            usage: null,
            stopReason: String(ev["stopReason"] ?? ""),
            ...(typeof ev["encryptionTier"] === "string"
              ? { encryptionTier: ev["encryptionTier"] as ConvexTurnEventDoc["encryptionTier"] }
              : {}),
            ...(typeof ev["keyEpoch"] === "number" ? { keyEpoch: ev["keyEpoch"] } : {}),
            ...(typeof ev["ciphertextEnvelope"] === "string"
              ? { ciphertextEnvelope: ev["ciphertextEnvelope"] }
              : {}),
            createdMs: now
          }
          list.push(doc)
          inserted.push(doc)
        }
        eventsByConv.set(convId, list)
        conversations.set(convId, { ...conv, lastEventSeq: list.length, updatedMs: now })
        return Effect.succeed({
          ok: true,
          status: 200,
          message: "",
          reply: {
            schema: "openagents.chat.sync-reply.v2",
            conversation: convId,
            turn: turnId,
            revision: conv.revision,
            lastEventSeq: list.length,
            replayed: false
          },
          events: inserted
        } as unknown as T)
      }
      if (pathName === "snapshots:recordTurnStartInternal") {
        const turnId = String(args?.["turnId"] ?? "")
        const convId = String(args?.["conversationId"] ?? "")
        const ordinal = [...turns.values()].filter((t) => t.conversationId === convId).length + 1
        const doc: ConvexTurnDoc = {
          accountId: String(args?.["accountId"] ?? ""),
          turnId,
          conversationId: convId,
          ordinal,
          state: 1,
          stopRequested: false,
          request: args?.["request"] as ConvexTurnDoc["request"],
          snapshot: { resumeAttempts: 0 },
          model: String(args?.["model"] ?? ""),
          compute: String(args?.["compute"] ?? "sandbox"),
          workspace: String(args?.["workspace"] ?? ""),
          stopReason: "",
          error: "",
          createdMs: now,
          updatedMs: now
        }
        turns.set(turnId, doc)
        return Effect.succeed(doc as unknown as T)
      }
      if (pathName === "snapshots:saveTurnCheckpointInternal") {
        const turnId = String(args?.["turnId"] ?? "")
        const existing = turns.get(turnId)
        if (!existing) return Effect.succeed(false as unknown as T)
        turns.set(turnId, {
          ...existing,
          snapshot: {
            ...existing.snapshot,
            workspace: args?.["workspace"] as ConvexTurnDoc["snapshot"]["workspace"]
          },
          updatedMs: now
        })
        return Effect.succeed(true as unknown as T)
      }
      if (pathName === "snapshots:saveTurnGitCheckpointInternal") {
        const turnId = String(args?.["turnId"] ?? "")
        const existing = turns.get(turnId)
        if (!existing) return Effect.succeed(false as unknown as T)
        turns.set(turnId, {
          ...existing,
          checkpointRef: String(args?.["checkpointRef"] ?? ""),
          snapshot: {
            ...existing.snapshot,
            gitCheckpoint: args?.["gitCheckpoint"] as ConvexTurnDoc["snapshot"]["gitCheckpoint"]
          },
          updatedMs: now
        })
        return Effect.succeed(true as unknown as T)
      }
      if (pathName === "snapshots:updateTurnStateInternal") {
        const turnId = String(args?.["turnId"] ?? "")
        const existing = turns.get(turnId)
        if (!existing) return Effect.succeed(false as unknown as T)
        turns.set(turnId, {
          ...existing,
          ...(typeof args?.["state"] === "number" ? { state: args["state"] } : {}),
          ...(typeof args?.["stopReason"] === "string" ? { stopReason: args["stopReason"] } : {}),
          ...(typeof args?.["error"] === "string" ? { error: args["error"] } : {}),
          updatedMs: now
        })
        return Effect.succeed(true as unknown as T)
      }
      return Effect.succeed(null as unknown as T)
    },
    action: <T>() => Effect.succeed(null as unknown as T),
    watchDesktopExec: () => Effect.succeed(null)
  }

  return { client, conversations, turns, eventsByConv }
}

describe("Step 1: SessionEventStore VaultCryptoV2 / Cloud KMS & Team CMEK At-Rest Encryption", () => {
  it("envelope-encrypts conversations.{title,triageSummary,blockedQuestion}, turns.{request,snapshot}, and turnEvents.{text,toolArgs,diff} as oa_v2: in Convex with zero stored plaintext, preserves legacy plaintext & e2ee_pq OA3E rows, and fails closed 423 Locked when Team CMEK is unavailable", async () => {
    const { local: localKms, provider: cloudKms } = makeSimulatedCloudKmsProvider(
      "session-event-store-kms-test"
    )
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: cloudKms,
      defaultKeyResource: EXAMPLE_KEK
    })
    const mock = makeMockConvexSessionBackend()
    const store = SessionEventStore.makeConvex(mock.client, { encryptionService })

    const accountId = "acct_session_owner"
    const teamId = "team_cmek_enterprise"

    // 1. Seed a legacy plaintext conversation + turn + event directly in Convex (pre-KMS migration)
    const legacyTitleSentinel = "LEGACY_CONV_TITLE_PLAIN_4401"
    const legacyMsgSentinel = "LEGACY_TURN_EVENT_PLAIN_4402"
    const legacyTaskSentinel = "LEGACY_TURN_TASK_PLAIN_4403"
    mock.conversations.set("conv_legacy_plain", {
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
    })
    mock.turns.set("turn_legacy_plain", {
      accountId,
      turnId: "turn_legacy_plain",
      conversationId: "conv_legacy_plain",
      ordinal: 1,
      state: 3,
      stopRequested: false,
      request: { task: legacyTaskSentinel, cwd: "/work/legacy" },
      snapshot: { resumeAttempts: 0 },
      model: "google/gemini-4-neon",
      compute: "sandbox",
      workspace: "/work/legacy",
      stopReason: "finished",
      error: "",
      createdMs: 1000,
      updatedMs: 1000
    })
    mock.eventsByConv.set("conv_legacy_plain", [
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
      }
    ])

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
    const toolArgsSentinel = "{\"path\":\"/secret/file_8821.ts\"}"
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

    // Record turn start + workspace & git checkpoints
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
      store.saveTurnGitCheckpoint(accountId, "turn_cmek_01", "refs/oa/checkpoints/turn_cmek_01", {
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
      })
    )

    // Append turn events with text, toolArgs, and diff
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

    // Also test applySync delta coalescing + encryption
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

    // 3. VERIFY ZERO PLAINTEXT IN RAW CONVEX ROWS
    const rawConv = mock.conversations.get("conv_cmek_encrypted")!
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.title))
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.triageSummary))
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.blockedQuestion))
    const rawConvDump = JSON.stringify(rawConv)
    assert.notInclude(rawConvDump, titleSentinel)
    assert.notInclude(rawConvDump, updatedTitleSentinel)
    assert.notInclude(rawConvDump, triageSentinel)
    assert.notInclude(rawConvDump, questionSentinel)

    const rawTurn = mock.turns.get("turn_cmek_01")!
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

    const rawEvs = mock.eventsByConv.get("conv_cmek_encrypted")!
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
    const readConv = await Effect.runPromise(store.getConversation(accountId, "conv_cmek_encrypted"))
    assert.isNotNull(readConv)
    assert.strictEqual(readConv!.title, updatedTitleSentinel)
    assert.strictEqual(readConv!.triageSummary, triageSentinel)
    assert.strictEqual(readConv!.blockedQuestion, questionSentinel)

    const readTurn = await Effect.runPromise(store.getLatestTurn(accountId, "conv_cmek_encrypted"))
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

    // Legacy plaintext row hydrates transparently alongside encrypted rows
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
    const rawE2eeConv = mock.conversations.get("conv_e2ee_pq")!
    assert.strictEqual(rawE2eeConv.encryptionTier, "e2ee_pq")
    assert.strictEqual(rawE2eeConv.ciphertextEnvelope, opaqueOa3eEnvelope)
    assert.isFalse(isVaultCryptoV2Envelope(rawE2eeConv.ciphertextEnvelope))
    const rawE2eeEvs = mock.eventsByConv.get("conv_e2ee_pq")!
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

    // Legacy plaintext still reads cleanly while CMEK is disabled
    const legacyWhileLocked = await Effect.runPromise(
      store.getConversation(accountId, "conv_legacy_plain")
    )
    assert.strictEqual(legacyWhileLocked?.title, legacyTitleSentinel)

    // Re-enabling CMEK restores full decryption
    localKms.enableKey(EXAMPLE_CMEK)
    const recoveredConv = await Effect.runPromise(
      store.getConversation(accountId, "conv_cmek_encrypted")
    )
    assert.strictEqual(recoveredConv?.title, updatedTitleSentinel)
  })

  it("encrypts account-scoped SessionEventStore memory records under Cloud KMS and exposes oa_v2: in raw inspection", async () => {
    const { provider } = makeSimulatedCloudKmsProvider("session-memory-cloud-kms")
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: provider,
      defaultKeyResource: EXAMPLE_KEK
    })
    const store = await Effect.runPromise(
      SessionEventStore.makeMemoryEffect({ encryptionService })
    )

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
    assert.isTrue(
      snap!.snapshot.messages.some((m) => m.text.includes(secretMsg))
    )
  })
})
