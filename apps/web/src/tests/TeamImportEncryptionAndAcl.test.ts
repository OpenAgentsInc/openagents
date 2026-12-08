import { gzipSync } from "node:zlib"
import { assert, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { markdownToTeamDocJson } from "@openagentsinc/shared/team-doc-schema.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { ConversationImportUploadStore } from "../server/ConversationImportUploadStore.ts"
import { LocalDevKmsAdapter } from "../server/crypto/CloudKmsProvider.ts"
import {
  EncryptionKeyService,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import {
  importConversationFromRaw,
  importConversationsBatch
} from "../server/ConversationImportService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { EventStoreError, SessionEventStore } from "../server/SessionEventStore.ts"
import type {
  ConvexConversationDoc,
  ConvexTurnDoc,
  ConvexTurnEventDoc
} from "../server/sessionEventConvex.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamDocStore, TeamDocStoreError } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TraceArchiveStore, TraceArchiveStoreError } from "../server/TraceArchiveStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"

const EXAMPLE_KEK =
  "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const TEAM_CMEK =
  "projects/enterprise-team/locations/us-central1/keyRings/team-ring/cryptoKeys/team-kek"

const extractFailure = <E>(exit: Exit.Exit<unknown, E>): E | null =>
  Exit.isFailure(exit) ? (Cause.squash(exit.cause) as E) : null

const makeClaudeJsonl = (opts: {
  readonly sessionId: string
  readonly cwd?: string | undefined
  readonly turns: ReadonlyArray<{ readonly user: string; readonly assistant: string }>
}): string => {
  const lines: Array<string> = []
  opts.turns.forEach((t, idx) => {
    lines.push(
      JSON.stringify({
        type: "user",
        sessionId: opts.sessionId,
        cwd: opts.cwd ?? "/workspace/app",
        timestamp: new Date(1_765_000_000_000 + idx * 2_000).toISOString(),
        message: { role: "user", content: t.user }
      })
    )
    lines.push(
      JSON.stringify({
        type: "assistant",
        sessionId: opts.sessionId,
        cwd: opts.cwd ?? "/workspace/app",
        timestamp: new Date(1_765_000_001_000 + idx * 2_000).toISOString(),
        message: {
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: t.assistant }]
        }
      })
    )
  })
  return lines.join("\n")
}

describe("Issues #14512 & #14513: KMS/CMEK Parity Across Import, TraceArchive, TeamDocs, ContextChunks & Granular Team ACLs", () => {
  it("resolves teamId from projectId BEFORE KMS encryption (zero decrypt_failed on cold read), batches 1,000 events in chunks, and fails closed 423 Locked when Team CMEK is disabled", async () => {
    const localKms = new LocalDevKmsAdapter({ seed: "proj-only-team-cmek-seed" })
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: localKms,
      defaultKeyResource: EXAMPLE_KEK
    })

    const teamId = "team_alpha_kms"
    const projectId = "proj_alpha_kms"
    const aliceId = "acct_alice"
    const bobId = "acct_bob"

    await Effect.runPromise(
      encryptionService.registerTeamCmk({
        teamId,
        kmsKeyResource: TEAM_CMEK,
        kmsProvider: "gcp_kms"
      })
    )

    const conversations = new Map<string, ConvexConversationDoc>()
    const turns = new Map<string, ConvexTurnDoc>()
    const eventsByConv = new Map<string, Array<ConvexTurnEventDoc>>()
    let batchMutationCalls = 0
    let singleAppendCalls = 0

    const mockConvex: ConvexAdminClientApi = {
      url: "https://mock.convex.local",
      query: <T>(pathName: string, args?: Record<string, unknown>) => {
        if (pathName === "snapshots:resolveConversationTenantInternal") {
          const acct = String(args?.["accountId"] ?? "")
          const reqProj = typeof args?.["projectId"] === "string" ? args["projectId"] : ""
          const reqTeam = typeof args?.["teamId"] === "string" ? args["teamId"] : ""
          const isMember = acct === aliceId || acct === bobId
          if (reqProj === projectId) {
            return Effect.succeed({
              authorized: isMember,
              effectiveTeamId: teamId
            } as unknown as T)
          }
          if (reqTeam === teamId) {
            return Effect.succeed({
              authorized: isMember,
              effectiveTeamId: teamId
            } as unknown as T)
          }
          return Effect.succeed({ authorized: false, effectiveTeamId: null } as unknown as T)
        }
        if (pathName === "snapshots:getConversationInternal") {
          const ext = String(args?.["externalId"] ?? "")
          const doc = conversations.get(ext) ?? null
          return Effect.succeed(doc as unknown as T)
        }
        if (pathName === "snapshots:listConversationsInternal") {
          const rows = [...conversations.values()]
          return Effect.succeed(rows as unknown as T)
        }
        if (pathName === "snapshots:listEventsInternal") {
          const convId = String(args?.["conversationId"] ?? "")
          const afterSeq = Number(args?.["afterSeq"] ?? 0)
          const limit = Number(args?.["limit"] ?? 500)
          const list = (eventsByConv.get(convId) ?? [])
            .filter((e) => e.sequence > afterSeq)
            .slice(0, limit)
          return Effect.succeed(list as unknown as T)
        }
        if (pathName === "snapshots:listTurnsInternal") {
          const convId = String(args?.["conversationId"] ?? "")
          return Effect.succeed(
            [...turns.values()].filter((t) => t.conversationId === convId) as unknown as T
          )
        }
        return Effect.succeed(null as unknown as T)
      },
      mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
        const now = Date.now()
        if (pathName === "snapshots:ensureConversationInternal") {
          const ext = String(args?.["externalId"] ?? "")
          const doc: ConvexConversationDoc = {
            accountId: String(args?.["accountId"] ?? ""),
            externalId: ext,
            revision: 1,
            title: String(args?.["title"] ?? ""),
            sourceDevice: String(args?.["sourceDevice"] ?? "import"),
            workspace: String(args?.["workspace"] ?? ""),
            teamId,
            ...(typeof args?.["projectId"] === "string" ? { projectId: args["projectId"] } : {}),
            ...(typeof args?.["access"] === "string"
              ? { access: args["access"] as ConvexConversationDoc["access"] }
              : { access: "team" }),
            ...(Array.isArray(args?.["memberAccountIds"])
              ? { memberAccountIds: args["memberAccountIds"] as Array<string> }
              : {}),
            ...(typeof args?.["encryptionTier"] === "string"
              ? {
                  encryptionTier:
                    args["encryptionTier"] as ConvexConversationDoc["encryptionTier"]
                }
              : {}),
            pinned: false,
            archived: false,
            lastEventSeq: 0,
            createdMs: now,
            updatedMs: now
          }
          conversations.set(ext, doc)
          return Effect.succeed(doc as unknown as T)
        }
        if (pathName === "snapshots:appendEventInternal") {
          singleAppendCalls += 1
          return Effect.succeed({} as unknown as T)
        }
        if (pathName === "snapshots:importEventsBatchInternal") {
          batchMutationCalls += 1
          const convId = String(args?.["conversationId"] ?? "")
          const acct = String(args?.["accountId"] ?? "")
          const incoming = (args?.["events"] as Array<Record<string, unknown>>) ?? []
          const list = eventsByConv.get(convId) ?? []
          const inserted: Array<ConvexTurnEventDoc> = []
          for (const item of incoming) {
            const seq = list.length + 1
            const ev: ConvexTurnEventDoc = {
              accountId: acct,
              conversationId: convId,
              turnId: String(item["turnId"] ?? ""),
              sequence: seq,
              kind: (item["kind"] as ConvexTurnEventDoc["kind"]) ?? "text_delta",
              text: String(item["text"] ?? ""),
              toolId: String(item["toolId"] ?? ""),
              toolName: String(item["toolName"] ?? ""),
              toolArgs: String(item["toolArgs"] ?? ""),
              diff: String(item["diff"] ?? ""),
              failed: Boolean(item["failed"]),
              approvalStatus:
                (item["approvalStatus"] as ConvexTurnEventDoc["approvalStatus"]) ?? "",
              compute: String(item["compute"] ?? "cloud"),
              model: String(item["model"] ?? ""),
              costMsat: Number(item["costMsat"] ?? 0),
              sourceDevice: String(item["sourceDevice"] ?? "import"),
              workspace: String(item["workspace"] ?? ""),
              usage: null,
              stopReason: String(item["stopReason"] ?? ""),
              createdMs: Number(item["createdMs"] ?? now)
            }
            list.push(ev)
            inserted.push(ev)
          }
          eventsByConv.set(convId, list)
          const conv = conversations.get(convId)
          if (conv) {
            conversations.set(convId, { ...conv, lastEventSeq: list.length, updatedMs: now })
          }
          return Effect.succeed({
            insertedCount: inserted.length,
            lastEventSeq: list.length,
            events: inserted
          } as unknown as T)
        }
        return Effect.succeed(null as unknown as T)
      },
      action: <T>() => Effect.succeed(null as unknown as T),
      watchDesktopExec: () => Effect.succeed(null)
    }

    const writerStore = SessionEventStore.makeConvex(mockConvex, { encryptionService })
    const traceStore = TraceArchiveStore.makeMemory({ encryptionService })

    // Generate a 250-turn (1,000-event) transcript with ONLY `projectId` (omitting `teamId`!)
    const secretPromptSentinel = "PROJECT_ONLY_PROMPT_SENTINEL_774411"
    const secretReplySentinel = "PROJECT_ONLY_REPLY_SENTINEL_885522"
    const turnsInput = Array.from({ length: 250 }, (_, idx) => ({
      user:
        idx === 0
          ? `Design ${secretPromptSentinel} workflow step ${idx}`
          : `Follow-up turn ${idx}`,
      assistant:
        idx === 0
          ? `Implemented ${secretReplySentinel} architecture.`
          : `Completed turn ${idx}.`
    }))

    const startMs = Date.now()
    const imported = await Effect.runPromise(
      importConversationFromRaw(
        { store: writerStore, traceStore },
        aliceId,
        {
          content: makeClaudeJsonl({
            sessionId: "ses_proj_only_1000",
            cwd: "/Users/private-local-user/secret-repo",
            turns: turnsInput
          }),
          projectId
          // Notice: teamId intentionally omitted!
        }
      )
    )
    const elapsedMs = Date.now() - startMs
    assert.isBelow(elapsedMs, 3_000)
    assert.strictEqual(imported.importedTurns, 250)
    assert.strictEqual(imported.importedEvents, 1_000)
    assert.strictEqual(singleAppendCalls, 0)
    assert.strictEqual(batchMutationCalls, 4) // 1,000 events / 250 per chunk = 4 mutations!
    assert.strictEqual(imported.conversation.teamId, teamId)

    // Verify raw Convex rows contain ONLY oa_v2: ciphertext and ZERO plaintext sentinels
    const rawConv = conversations.get(imported.conversation.id)!
    assert.isTrue(isVaultCryptoV2Envelope(rawConv.title))
    assert.notInclude(rawConv.title, secretPromptSentinel)

    const rawEvents = eventsByConv.get(imported.conversation.id)!
    assert.strictEqual(rawEvents.length, 1_000)
    assert.isTrue(isVaultCryptoV2Envelope(rawEvents[0]!.text))
    for (const ev of rawEvents) {
      assert.notInclude(ev.text, secretPromptSentinel)
      assert.notInclude(ev.text, secretReplySentinel)
    }

    // Verify archived trace ALSO inherited resolved `teamId` and encrypted `title` + `cwd` + `rawAtif`!
    assert.isDefined(imported.traceId)
    const rawTrace = await Effect.runPromise(
      traceStore.getRawStoredTraceForInspection!(aliceId, imported.traceId!)
    )
    assert.isNotNull(rawTrace)
    assert.strictEqual(rawTrace!.teamId, teamId)
    assert.isTrue(isVaultCryptoV2Envelope(rawTrace!.rawAtif))
    assert.notInclude(rawTrace!.rawAtif, secretPromptSentinel)
    assert.notInclude(rawTrace!.cwd, "private-local-user")

    // Cold read from a brand-new SessionEventStore instance (empty RAM tenant cache!) MUST decrypt cleanly!
    const coldReaderStore = SessionEventStore.makeConvex(mockConvex, { encryptionService })
    const coldConv = await Effect.runPromise(
      coldReaderStore.getConversation(bobId, imported.conversation.id)
    )
    assert.isNotNull(coldConv)
    assert.include(coldConv!.title, secretPromptSentinel)

    const coldEvents = await Effect.runPromise(
      coldReaderStore.listEvents(bobId, imported.conversation.id, 0, 10)
    )
    assert.isTrue(coldEvents.some((e) => e.text.includes(secretPromptSentinel)))
    assert.isTrue(coldEvents.some((e) => e.text.includes(secretReplySentinel)))

    // Disable Team CMEK + evict cached DEKs -> both conversation & trace reads fail closed with 423 Locked!
    localKms.disableKey(TEAM_CMEK)
    await Effect.runPromise(encryptionService.evictTeamDeks(teamId))

    const lockedConvExit = await Effect.runPromiseExit(
      coldReaderStore.getConversation(bobId, imported.conversation.id)
    )
    const lockedConvErr = extractFailure(lockedConvExit) as EventStoreError | null
    assert.isNotNull(lockedConvErr)
    assert.strictEqual(lockedConvErr!.status, 423)

    const lockedTraceExit = await Effect.runPromiseExit(
      traceStore.getTrace(bobId, imported.traceId!)
    )
    const lockedTraceErr = extractFailure(lockedTraceExit) as TraceArchiveStoreError | null
    assert.isNotNull(lockedTraceErr)
    assert.strictEqual(lockedTraceErr!.status, 423)
  })

  it("seals TeamDocs (title, docJson, stepJson) and ProContextService contextChunks under oa_v2: KMS/CMEK and enforces 423 Locked", async () => {
    const localKms = new LocalDevKmsAdapter({ seed: "teamdocs-context-cmek-seed" })
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: localKms,
      defaultKeyResource: EXAMPLE_KEK
    })

    const teamProjectStore = TeamProjectStore.makeMemory()
    const aliceId = "acct_doc_alice"
    const team = await Effect.runPromise(
      teamProjectStore.createTeam(
        aliceId,
        { name: "Confidential Engineering", visibility: "private" },
        { email: "alice@example.com", displayName: "Alice" }
      )
    )
    const project = await Effect.runPromise(
      teamProjectStore.upsertProject(aliceId, {
        name: "Scheduling Initiative",
        teamId: team.id,
        visibility: "private"
      })
    )

    await Effect.runPromise(
      encryptionService.registerTeamCmk({
        teamId: team.id,
        kmsKeyResource: TEAM_CMEK,
        kmsProvider: "gcp_kms"
      })
    )

    // 1. TeamDocStore at-rest oa_v2: encryption + ProseMirror step encryption + 423 Locked
    const docStore = TeamDocStore.makeMemory(teamProjectStore, {
      encryptionService,
      encryptAtRest: true
    })
    const docTitleSentinel = "SECRET-INITIATIVE-ROADMAP-TITLE-901"
    const docBodySentinel = "SECRET-POS-RESERVATION-SPEC-BODY-902"
    const initialDocJson = markdownToTeamDocJson(`# Plan\n\nInitial outline for ${docBodySentinel}.`)
    const createdDoc = await Effect.runPromise(
      docStore.create(aliceId, team.id, {
        title: docTitleSentinel,
        access: "team",
        memberAccountIds: [],
        docJson: initialDocJson
      })
    )
    const createdDocDetail = await Effect.runPromise(docStore.get(aliceId, createdDoc.docId))
    assert.isNotNull(createdDocDetail)
    assert.strictEqual(createdDocDetail!.title, docTitleSentinel)

    const updatedDocSentinel = "SECRET-STEP-DIFF-PAYLOAD-903"
    const editedDoc = await Effect.runPromise(
      docStore.applyEdit(aliceId, createdDoc.docId, {
        docJson: markdownToTeamDocJson(
          `# Plan\n\nInitial outline for ${docBodySentinel}.\n\nAdded ${updatedDocSentinel}.`
        ),
        actorKind: "agent",
        actorLabel: "Alice Agent"
      })
    )
    assert.isTrue(editedDoc.ok)
    assert.isAtLeast(editedDoc.stepsApplied, 1)

    const rawDoc = await Effect.runPromise(
      docStore.getRawStoredDocForInspection!(createdDoc.docId)
    )
    assert.isNotNull(rawDoc)
    assert.isTrue(rawDoc!.encrypted)
    assert.isTrue(isVaultCryptoV2Envelope(rawDoc!.title))
    assert.isTrue(isVaultCryptoV2Envelope(rawDoc!.docJson))
    assert.notInclude(rawDoc!.title, docTitleSentinel)
    assert.notInclude(rawDoc!.docJson, docBodySentinel)
    assert.notInclude(rawDoc!.docJson, updatedDocSentinel)
    assert.isAtLeast(rawDoc!.steps.length, 1)
    for (const s of rawDoc!.steps) {
      assert.isTrue(isVaultCryptoV2Envelope(s.stepJson))
      assert.notInclude(s.stepJson, docBodySentinel)
      assert.notInclude(s.stepJson, updatedDocSentinel)
    }

    // 2. ProContextService contextChunks oa_v2: persistence + cold-start read-through
    const storedContextRows = new Map<string, Record<string, unknown>>()
    const mockContextConvex: ConvexAdminClientApi = {
      url: "https://mock.convex.local",
      query: <T>(pathName: string, args?: Record<string, unknown>) => {
        if (pathName === "contextStores:listContextChunksInternal") {
          const pid = String(args?.["projectId"] ?? "")
          const rows = [...storedContextRows.values()].filter((r) => r["projectId"] === pid)
          return Effect.succeed(rows as unknown as T)
        }
        return Effect.succeed([] as unknown as T)
      },
      mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
        if (pathName === "contextStores:upsertContextChunkInternal") {
          const rec = { ...(args ?? {}) }
          storedContextRows.set(String(rec["chunkId"] ?? ""), rec)
          return Effect.succeed({ created: true } as unknown as T)
        }
        return Effect.succeed({ ok: true } as unknown as T)
      },
      action: <T>() => Effect.succeed(null as unknown as T),
      watchDesktopExec: () => Effect.succeed(null)
    }

    const baseLayer = Layer.mergeAll(
      Layer.succeed(TeamProjectStore, teamProjectStore),
      Layer.succeed(TeamDocStore, docStore),
      Layer.succeed(EncryptionKeyService, encryptionService),
      ProjectWorkspaceStore.layerMemory.pipe(
        Layer.provide(Layer.succeed(TeamProjectStore, teamProjectStore))
      ),
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      WorkerBackend.layerUnattached()
    )
    const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const contextLayer1 = ProContextService.layerMemory({
      convexClient: mockContextConvex
    }).pipe(Layer.provideMerge(hubLayer))

    const chunkSentinel = "ENCRYPTED_CONTEXT_CHUNK_SENTINEL_4455"
    await Effect.runPromise(
      Effect.gen(function*() {
        const ctxSvc = yield* ProContextService
        yield* ctxSvc.upsertContextChunk(aliceId, {
          ownerId: project.id,
          projectId: project.id,
          teamId: team.id,
          scope: "project",
          visibility: "team",
          sourceKind: "repo_doc",
          sourceId: "doc_arch_1",
          pathOrUrl: "/docs/arch-1.md",
          title: `Architecture ${chunkSentinel}`,
          text: `Detailed specification for ${chunkSentinel} under CMEK.`
        })
      }).pipe(Effect.provide(contextLayer1))
    )

    assert.strictEqual(storedContextRows.size, 1)
    const rawChunkRow = [...storedContextRows.values()][0]!
    assert.isTrue(isVaultCryptoV2Envelope(String(rawChunkRow["title"] ?? "")))
    assert.isTrue(isVaultCryptoV2Envelope(String(rawChunkRow["text"] ?? "")))
    assert.notInclude(JSON.stringify(rawChunkRow), chunkSentinel)

    // Fresh cold-start ProContextService instance hydrates encrypted Convex chunks AND TeamDocs!
    const contextLayerCold = ProContextService.layerMemory({
      convexClient: mockContextConvex
    }).pipe(Layer.provideMerge(hubLayer))
    const selected = await Effect.runPromise(
      Effect.gen(function*() {
        const ctxSvc = yield* ProContextService
        return yield* ctxSvc.selectProjectContext(aliceId, project.id, {
          query: `${chunkSentinel} ${updatedDocSentinel}`,
          maxTokens: 4_000
        })
      }).pipe(Effect.provide(contextLayerCold))
    )
    const combinedSelectedText = selected.selected
      .map((s) => `${s.chunk.title} ${s.chunk.text}`)
      .join("\n")
    assert.include(combinedSelectedText, chunkSentinel)
    assert.include(combinedSelectedText, updatedDocSentinel)

    // Disable Team CMEK -> TeamDocStore fails closed with 423 Locked!
    localKms.disableKey(TEAM_CMEK)
    await Effect.runPromise(encryptionService.evictTeamDeks(team.id))
    const lockedDocExit = await Effect.runPromiseExit(docStore.get(aliceId, createdDoc.docId))
    const lockedDocErr = extractFailure(lockedDocExit) as TeamDocStoreError | null
    assert.isNotNull(lockedDocErr)
    assert.strictEqual(lockedDocErr!.status, 423)
  })

  it("enforces private / people / team conversation & trace ACLs across Alice, Bob, Carol, removed members, and agent context selection", async () => {
    const teamProjectStore = TeamProjectStore.makeMemory()
    const aliceId = "acct_acl_alice"
    const bobId = "acct_acl_bob"
    const carolId = "acct_acl_carol"
    const daveId = "acct_acl_dave"

    const team = await Effect.runPromise(
      teamProjectStore.createTeam(
        aliceId,
        { name: "Operations Team", visibility: "private" },
        { email: "alice@ops.example", displayName: "Alice" }
      )
    )
    for (const [acct, email, name] of [
      [bobId, "bob@ops.example", "Bob"],
      [carolId, "carol@ops.example", "Carol"],
      [daveId, "dave@ops.example", "Dave"]
    ] as const) {
      const inv = await Effect.runPromise(
        teamProjectStore.inviteMember(aliceId, team.id, { email, role: "member" })
      )
      assert.isNotNull(inv.invitation)
      await Effect.runPromise(
        teamProjectStore.acceptInvitation(acct, inv.invitation!.id, { email, displayName: name })
      )
    }

    const project = await Effect.runPromise(
      teamProjectStore.upsertProject(aliceId, {
        name: "POS & Scheduling",
        teamId: team.id,
        visibility: "private"
      })
    )

    const resolveTeamRole = (accountId: string, teamId: string) =>
      Effect.runSync(
        teamProjectStore.getTeam(accountId, teamId).pipe(
          Effect.map((t) => t?.currentUserRole ?? null),
          Effect.orElseSucceed(() => null)
        )
      )
    const sessionStore = await Effect.runPromise(
      SessionEventStore.makeMemoryEffect({ resolveTeamRole })
    )
    const traceStore = TraceArchiveStore.makeMemory({ resolveTeamRole })

    const privateSentinel = "ALICE_PRIVATE_POS_NOTES_111"
    const peopleSentinel = "ALICE_CAROL_SHARED_SCHEDULING_222"
    const teamSentinel = "TEAM_WIDE_RESERVATION_PLAN_333"

    const batch = await Effect.runPromise(
      importConversationsBatch(
        { store: sessionStore, traceStore, teamProjectStore },
        aliceId,
        [
          {
            content: makeClaudeJsonl({
              sessionId: "ses_acl_priv",
              turns: [{ user: `Draft ${privateSentinel}`, assistant: `Saved ${privateSentinel}` }]
            }),
            teamId: team.id,
            projectId: project.id,
            access: "private"
          },
          {
            content: makeClaudeJsonl({
              sessionId: "ses_acl_people",
              turns: [{ user: `Review ${peopleSentinel}`, assistant: `Shared ${peopleSentinel}` }]
            }),
            teamId: team.id,
            projectId: project.id,
            access: "people",
            memberAccountIds: [carolId]
          },
          {
            content: makeClaudeJsonl({
              sessionId: "ses_acl_team",
              turns: [{ user: `Publish ${teamSentinel}`, assistant: `Live ${teamSentinel}` }]
            }),
            teamId: team.id,
            projectId: project.id,
            access: "team"
          }
        ]
      )
    )
    assert.strictEqual(batch.succeeded, 3)
    const privConvId = (batch.items[0]!.result as { conversation: { id: string } }).conversation.id
    const peopleConvId = (batch.items[1]!.result as { conversation: { id: string } }).conversation.id
    const teamConvId = (batch.items[2]!.result as { conversation: { id: string } }).conversation.id

    // Remove Dave from the team -> Dave must lose ALL access immediately
    await Effect.runPromise(teamProjectStore.removeMember(aliceId, team.id, daveId))

    // 1. listConversations
    const aliceList = await Effect.runPromise(
      sessionStore.listConversations(aliceId, { teamId: team.id })
    )
    const bobList = await Effect.runPromise(
      sessionStore.listConversations(bobId, { teamId: team.id })
    )
    const carolList = await Effect.runPromise(
      sessionStore.listConversations(carolId, { teamId: team.id })
    )
    const daveList = await Effect.runPromise(
      sessionStore.listConversations(daveId, { teamId: team.id })
    )

    assert.sameMembers(
      aliceList.map((c) => c.id),
      [privConvId, peopleConvId, teamConvId]
    )
    assert.sameMembers(
      bobList.map((c) => c.id),
      [teamConvId]
    )
    assert.sameMembers(
      carolList.map((c) => c.id),
      [peopleConvId, teamConvId]
    )
    assert.strictEqual(daveList.length, 0)

    // 2. Direct getConversation & searchConversations isolation
    assert.isNull(await Effect.runPromise(sessionStore.getConversation(bobId, privConvId)))
    assert.isNull(await Effect.runPromise(sessionStore.getConversation(bobId, peopleConvId)))
    assert.isNotNull(await Effect.runPromise(sessionStore.getConversation(carolId, peopleConvId)))
    assert.isNull(await Effect.runPromise(sessionStore.getConversation(carolId, privConvId)))

    const bobSearchPriv = await Effect.runPromise(
      sessionStore.searchConversations(bobId, privateSentinel)
    )
    assert.strictEqual(bobSearchPriv.length, 0)

    const aliceSearchPriv = await Effect.runPromise(
      sessionStore.searchConversations(aliceId, privateSentinel)
    )
    assert.strictEqual(aliceSearchPriv.length, 1)

    // 3. TraceArchiveStore team ACL isolation
    const aliceTraces = await Effect.runPromise(
      traceStore.listTraces(aliceId, { teamId: team.id })
    )
    const bobTraces = await Effect.runPromise(
      traceStore.listTraces(bobId, { teamId: team.id })
    )
    const carolTraces = await Effect.runPromise(
      traceStore.listTraces(carolId, { teamId: team.id })
    )
    assert.strictEqual(aliceTraces.length, 3)
    assert.strictEqual(bobTraces.length, 1)
    assert.strictEqual(carolTraces.length, 2)

    // 4. Agent Context Inheritance (ProContextService.selectProjectContext)
    const docStore = TeamDocStore.makeMemory(teamProjectStore)
    const baseLayer = Layer.mergeAll(
      Layer.succeed(TeamProjectStore, teamProjectStore),
      Layer.succeed(TeamDocStore, docStore),
      Layer.succeed(SessionEventStore, sessionStore),
      ProjectWorkspaceStore.layerMemory.pipe(
        Layer.provide(Layer.succeed(TeamProjectStore, teamProjectStore))
      ),
      MemoryLedgerStore.layerMemory,
      WorkerBackend.layerUnattached()
    )
    const ctxLayer = ProContextService.layerMemory().pipe(
      Layer.provideMerge(SessionHub.layer.pipe(Layer.provideMerge(baseLayer)))
    )

    const aliceAgentCtx = await Effect.runPromise(
      Effect.gen(function*() {
        const svc = yield* ProContextService
        return yield* svc.selectProjectContext(aliceId, project.id, {
          query: `${privateSentinel} ${peopleSentinel} ${teamSentinel}`,
          maxTokens: 6_000
        })
      }).pipe(Effect.provide(ctxLayer))
    )
    const bobAgentCtx = await Effect.runPromise(
      Effect.gen(function*() {
        const svc = yield* ProContextService
        return yield* svc.selectProjectContext(bobId, project.id, {
          query: `${privateSentinel} ${peopleSentinel} ${teamSentinel}`,
          maxTokens: 6_000
        })
      }).pipe(Effect.provide(ctxLayer))
    )

    const aliceCtxDump = JSON.stringify(aliceAgentCtx.selected)
    const bobCtxDump = JSON.stringify(bobAgentCtx.selected)
    assert.include(aliceCtxDump, privateSentinel)
    assert.include(aliceCtxDump, peopleSentinel)
    assert.include(aliceCtxDump, teamSentinel)
    assert.notInclude(bobCtxDump, privateSentinel)
    assert.notInclude(bobCtxDump, peopleSentinel)
    assert.include(bobCtxDump, teamSentinel)

    // 5. Promote Alice's private conversation -> team: Bob immediately gains access!
    await Effect.runPromise(
      sessionStore.updateConversationMeta(aliceId, privConvId, { access: "team" })
    )
    const bobAfterPromote = await Effect.runPromise(
      sessionStore.getConversation(bobId, privConvId)
    )
    assert.isNotNull(bobAfterPromote)
    assert.strictEqual(bobAfterPromote!.access, "team")
  })

  it("enforces Team ACL parity (access: team vs private and non-member rejection) for multi-part chunked imports", async () => {
    const SECRET = "team-acl-chunked-import-secret-0123456789abcdef0123456789"
    const teamProjectStore = TeamProjectStore.makeMemory()
    const aliceId = "acct_chunk_acl_alice"
    const bobId = "acct_chunk_acl_bob"
    const eveId = "acct_chunk_acl_eve"

    const team = await Effect.runPromise(
      teamProjectStore.createTeam(
        aliceId,
        { name: "Chunked ACL Team", visibility: "private" },
        { email: "alice@chunk.example", displayName: "Alice" }
      )
    )
    const inv = await Effect.runPromise(
      teamProjectStore.inviteMember(aliceId, team.id, {
        email: "bob@chunk.example",
        role: "member"
      })
    )
    assert.isNotNull(inv.invitation)
    await Effect.runPromise(
      teamProjectStore.acceptInvitation(bobId, inv.invitation!.id, {
        email: "bob@chunk.example",
        displayName: "Bob"
      })
    )

    const resolveTeamRole = (accountId: string, teamId: string) =>
      Effect.runSync(
        teamProjectStore.getTeam(accountId, teamId).pipe(
          Effect.map((t) => t?.currentUserRole ?? null),
          Effect.orElseSucceed(() => null)
        )
      )

    const encryptionService = makeEncryptionKeyService({
      kmsProvider: new LocalDevKmsAdapter({ seed: "chunked-acl-test-seed" }),
      defaultKeyResource: EXAMPLE_KEK
    })
    const sessionStore = await Effect.runPromise(
      SessionEventStore.makeMemoryEffect({ resolveTeamRole, encryptionService })
    )
    const traceStore = TraceArchiveStore.makeMemory({ resolveTeamRole, encryptionService })
    const importUploadStore = ConversationImportUploadStore.makeMemory({ encryptionService })

    const baseLayer = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: SECRET,
          apiTokens: new Map(),
          defaultDevAccount: "acct_dev"
        })
      ),
      GoalVerifier.layerFromEnv,
      Layer.succeed(TeamProjectStore, teamProjectStore),
      Layer.succeed(SessionEventStore, sessionStore),
      Layer.succeed(TraceArchiveStore, traceStore),
      Layer.succeed(ConversationImportUploadStore, importUploadStore),
      Layer.succeed(EncryptionKeyService, encryptionService),
      WorkerBackend.layerUnattached(),
      WorkspaceService.layerFromEnv,
      DesktopHostHub.layerMemory.pipe(
        Layer.provideMerge(Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()))
      )
    )
    const router = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(SessionHub.layer.pipe(Layer.provideMerge(baseLayer)))
    )
    const { handler, dispose } = HttpRouter.toWebHandler(router)

    const bearer = (acct: string) =>
      `Bearer ${signNativeAccessToken({ accountId: acct, kind: "person", label: acct }, SECRET)}`

    const uploadChunked = async (
      acct: string,
      opts: {
        readonly title: string
        readonly access: "team" | "private"
        readonly teamId: string
        readonly sessionId: string
      }
    ) => {
      const jsonl = makeClaudeJsonl({
        sessionId: opts.sessionId,
        turns: [{ user: `Hello ${opts.title}`, assistant: `Reply for ${opts.title}` }]
      })
      const encoded = gzipSync(Buffer.from(jsonl, "utf8")).toString("base64")
      const mid = Math.ceil(encoded.length / 2)
      const p0 = encoded.slice(0, mid)
      const p1 = encoded.slice(mid)

      const startRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: bearer(acct), "content-type": "application/json" },
          body: JSON.stringify({
            title: opts.title,
            teamId: opts.teamId,
            access: opts.access,
            contentEncoding: "gzip+base64"
          })
        })
      )
      if (startRes.status !== 201) return { status: startRes.status, body: await startRes.json() }
      const { uploadId } = (await startRes.json()) as { uploadId: string }

      for (const [idx, data] of [
        [1, p1],
        [0, p0]
      ] as const) {
        const putRes = await handler(
          new Request(
            `http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/${idx}`,
            {
              method: "PUT",
              headers: { authorization: bearer(acct) },
              body: data
            }
          )
        )
        assert.strictEqual(putRes.status, 200)
      }

      const completeRes = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { authorization: bearer(acct), "content-type": "application/json" },
          body: JSON.stringify({ partCount: 2 })
        })
      )
      return { status: completeRes.status, body: await completeRes.json() }
    }

    try {
      // 1. Alice imports with access: "team" -> Bob (teammate) can read & list it; Eve (outsider) cannot
      const teamImport = await uploadChunked(aliceId, {
        title: "Chunked Team Shared Thread",
        access: "team",
        teamId: team.id,
        sessionId: "chunk_team_1"
      })
      assert.strictEqual(teamImport.status, 201)
      const teamConvId = (teamImport.body as { conversation: { id: string } }).conversation.id

      const bobTeamRead = await handler(
        new Request(`http://localhost/api/v1/conversations/${teamConvId}`, {
          headers: { authorization: bearer(bobId) }
        })
      )
      assert.strictEqual(bobTeamRead.status, 200)

      const eveTeamRead = await handler(
        new Request(`http://localhost/api/v1/conversations/${teamConvId}`, {
          headers: { authorization: bearer(eveId) }
        })
      )
      assert.strictEqual(eveTeamRead.status, 404)

      // 2. Alice imports with access: "private" -> Alice can read; Bob (teammate) gets 404 & doesn't see it in team list
      const privImport = await uploadChunked(aliceId, {
        title: "Chunked Team Private Thread",
        access: "private",
        teamId: team.id,
        sessionId: "chunk_priv_1"
      })
      assert.strictEqual(privImport.status, 201)
      const privConvId = (privImport.body as { conversation: { id: string } }).conversation.id

      const alicePrivRead = await handler(
        new Request(`http://localhost/api/v1/conversations/${privConvId}`, {
          headers: { authorization: bearer(aliceId) }
        })
      )
      assert.strictEqual(alicePrivRead.status, 200)

      const bobPrivRead = await handler(
        new Request(`http://localhost/api/v1/conversations/${privConvId}`, {
          headers: { authorization: bearer(bobId) }
        })
      )
      assert.strictEqual(bobPrivRead.status, 404)

      const bobListRes = await handler(
        new Request(`http://localhost/api/v1/conversations?teamId=${encodeURIComponent(team.id)}`, {
          headers: { authorization: bearer(bobId) }
        })
      )
      assert.strictEqual(bobListRes.status, 200)
      const bobList = (await bobListRes.json()) as { conversations: Array<{ id: string }> }
      assert.isTrue(bobList.conversations.some((c) => c.id === teamConvId))
      assert.isFalse(bobList.conversations.some((c) => c.id === privConvId))

      // 3. Non-member Eve cannot start or complete a chunked upload into the team (403)
      const eveStart = await uploadChunked(eveId, {
        title: "Outsider Attempt",
        access: "team",
        teamId: team.id,
        sessionId: "chunk_eve_1"
      })
      assert.strictEqual(eveStart.status, 403)
    } finally {
      await dispose()
    }
  })
})
