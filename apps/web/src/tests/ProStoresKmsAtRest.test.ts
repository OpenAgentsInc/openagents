import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { assert, afterEach, describe, it } from "@effect/vitest"
import { Cause, Effect, Exit } from "effect"
import {
  CmekUnavailableError,
  LocalDevKmsAdapter,
  type KmsProvider
} from "../server/crypto/CloudKmsProvider.ts"
import { makeEncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { DocumentText } from "../server/DocumentText.ts"
import { MemoryLedgerStore, MemoryLedgerStoreError } from "../server/MemoryLedgerStore.ts"
import { SessionUploadError, SessionUploadStore } from "../server/SessionUploadStore.ts"
import { TraceArchiveStore, TraceArchiveStoreError } from "../server/TraceArchiveStore.ts"

const EXAMPLE_KEK = "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
const EXAMPLE_CMEK = "projects/customer-project/locations/us-central1/keyRings/cust-ring/cryptoKeys/cust-cmek"

const tempDirs: Array<string> = []

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** Wraps `LocalDevKmsAdapter` with `providerKind: "gcp_kms"` to exercise Cloud KMS active mode. */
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

const sampleAtifJsonl = (opts: {
  readonly sessionId: string
  readonly userMsg: string
  readonly agentMsg: string
}): string =>
  [
    JSON.stringify({
      type: "meta",
      meta: {
        schema_version: "ATIF-v2.0",
        document_type: "trajectories",
        create_time: "2026-12-08T01:00:00Z"
      }
    }),
    JSON.stringify({
      type: "trajectory",
      session_id: opts.sessionId,
      trajectory_id: opts.sessionId,
      trajectory: {
        status: "completed",
        start_time: "2026-12-08T01:00:00Z",
        end_time: "2026-12-08T01:00:03Z",
        agent: { name: "antigravity", model: { name: "gemini-4-neon" } },
        environments: [{ name: "host", cwd: "~/work/openagents", vcs: { system: "git", branch: "main" } }],
        extensions: {
          "com.openagents.trace": { source_harness: "antigravity", cwd: "~/work/openagents", git_branch: "main" }
        }
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: opts.sessionId,
      trajectory_id: opts.sessionId,
      step: {
        step_id: 1,
        start_time: "2026-12-08T01:00:01Z",
        source: "user",
        content: [{ type: "text", text: opts.userMsg }]
      }
    }),
    JSON.stringify({
      type: "step",
      session_id: opts.sessionId,
      trajectory_id: opts.sessionId,
      step: {
        step_id: 2,
        start_time: "2026-12-08T01:00:02Z",
        source: "agent",
        model: { name: "gemini-4-neon" },
        content: [{ type: "text", text: opts.agentMsg }]
      }
    })
  ].join("\n")

const extractFailure = <E>(exit: Exit.Exit<unknown, E>): E | null => {
  if (!Exit.isFailure(exit)) return null
  return Cause.squash(exit.cause) as E
}

describe("Pro Cloud User-Data Stores: VaultCryptoV2 / Cloud KMS & Team CMEK At-Rest Encryption", () => {
  describe("TraceArchiveStore (atifTraces)", () => {
    it("encrypts rawAtif as oa_v2: under Cloud KMS, hydrates legacy plaintext cleanly, and fails closed 423 Locked when team CMEK is disabled", async () => {
      const localKms = new LocalDevKmsAdapter({ seed: "trace-store-cmek-test" })
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: localKms,
        defaultKeyResource: EXAMPLE_KEK
      })
      const store = TraceArchiveStore.makeMemory({ encryptionService })
      const accountId = "acct_trace_owner"
      const teamId = "team_trace_enterprise"

      // 1. Ingest a legacy plaintext trace BEFORE team CMEK is registered
      const legacySentinel = "LEGACY_TRACE_PLAINTEXT_SENTINEL_1001"
      const legacyReceipt = await Effect.runPromise(
        store.ingestTrace(accountId, {
          rawAtif: sampleAtifJsonl({
            sessionId: "trc-legacy-01",
            userMsg: `Inspect ${legacySentinel}`,
            agentMsg: "Legacy plaintext trace stored prior to CMEK activation."
          }),
          teamId
        })
      )
      assert.isTrue(legacyReceipt.created)
      const rawLegacy = await Effect.runPromise(
        store.getRawStoredTraceForInspection!(accountId, legacyReceipt.trace.id)
      )
      assert.isNotNull(rawLegacy)
      assert.isFalse(isVaultCryptoV2Envelope(rawLegacy!.rawAtif))
      assert.include(rawLegacy!.rawAtif, legacySentinel)

      // 2. Register team CMEK and ingest a sensitive trace
      await Effect.runPromise(
        encryptionService.registerTeamCmk({
          teamId,
          kmsKeyResource: EXAMPLE_CMEK,
          kmsProvider: "gcp_kms"
        })
      )
      const secretSentinel = "CONFIDENTIAL_TRACE_SENTINEL_994411"
      const encReceipt = await Effect.runPromise(
        store.ingestTrace(accountId, {
          rawAtif: sampleAtifJsonl({
            sessionId: "trc-cmek-02",
            userMsg: `Analyze ${secretSentinel} incident report`,
            agentMsg: `Confirmed containment for ${secretSentinel}.`
          }),
          teamId
        })
      )
      assert.isTrue(encReceipt.created)

      // 3. Raw stored atifTraces.rawAtif MUST be oa_v2: ciphertext with ZERO plaintext sentinel strings!
      const rawEnc = await Effect.runPromise(
        store.getRawStoredTraceForInspection!(accountId, encReceipt.trace.id)
      )
      assert.isNotNull(rawEnc)
      assert.isTrue(rawEnc!.encrypted)
      assert.isTrue(isVaultCryptoV2Envelope(rawEnc!.rawAtif))
      assert.notInclude(rawEnc!.rawAtif, secretSentinel)
      assert.notInclude(rawEnc!.searchText, secretSentinel)

      // 4. Round-trip read returns exact original plaintext for BOTH legacy and encrypted traces
      const hydratedLegacy = await Effect.runPromise(
        store.getTraceRaw(accountId, legacyReceipt.trace.id)
      )
      assert.isNotNull(hydratedLegacy)
      assert.include(hydratedLegacy!.rawAtif, legacySentinel)

      const hydratedEnc = await Effect.runPromise(
        store.getTraceRaw(accountId, encReceipt.trace.id)
      )
      assert.isNotNull(hydratedEnc)
      assert.include(hydratedEnc!.rawAtif, secretSentinel)

      const stepsPage = await Effect.runPromise(
        store.getTraceSteps(accountId, encReceipt.trace.id)
      )
      assert.isNotNull(stepsPage)
      assert.isTrue(stepsPage!.steps.some((s) => s.message.includes(secretSentinel)))

      const searchRes = await Effect.runPromise(
        store.searchTraces(accountId, { query: secretSentinel })
      )
      assert.strictEqual(searchRes.hits.length, 1)
      assert.strictEqual(searchRes.hits[0]!.trace.id, encReceipt.trace.id)

      // 5. KILL-SWITCH: disable team CMEK + evict DEKs -> reads fail closed with 423 Locked (CmekUnavailableError)!
      localKms.disableKey(EXAMPLE_CMEK)
      await Effect.runPromise(encryptionService.evictTeamDeks(teamId))

      const rawLockedExit = await Effect.runPromiseExit(
        store.getTraceRaw(accountId, encReceipt.trace.id)
      )
      const rawLockedErr = extractFailure(rawLockedExit)
      assert.instanceOf(rawLockedErr, TraceArchiveStoreError)
      assert.strictEqual(rawLockedErr!.status, 423)
      assert.strictEqual(rawLockedErr!.code, "cmk_unavailable")
      assert.instanceOf(rawLockedErr!.cause, CmekUnavailableError)

      const stepsLockedExit = await Effect.runPromiseExit(
        store.getTraceSteps(accountId, encReceipt.trace.id)
      )
      const stepsLockedErr = extractFailure(stepsLockedExit)
      assert.instanceOf(stepsLockedErr, TraceArchiveStoreError)
      assert.strictEqual(stepsLockedErr!.status, 423)

      // Legacy plaintext trace STILL hydrates even while CMEK is disabled
      const legacyStillOk = await Effect.runPromise(
        store.getTraceRaw(accountId, legacyReceipt.trace.id)
      )
      assert.isNotNull(legacyStillOk)
      assert.include(legacyStillOk!.rawAtif, legacySentinel)

      // 6. Re-enable CMEK -> encrypted trace reads recover cleanly
      localKms.enableKey(EXAMPLE_CMEK)
      const recovered = await Effect.runPromise(store.getTraceRaw(accountId, encReceipt.trace.id))
      assert.isNotNull(recovered)
      assert.include(recovered!.rawAtif, secretSentinel)
    })

    it("encrypts account-scoped rawAtif in Convex mode when Cloud KMS is active and hydrates legacy plaintext Convex docs", async () => {
      const { provider } = makeSimulatedCloudKmsProvider("trace-convex-cloud-kms")
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: provider,
        defaultKeyResource: EXAMPLE_KEK
      })

      const storedDocs = new Map<string, Record<string, unknown>>()
      const mockConvex: ConvexAdminClientApi = {
        url: "https://mock.convex.local",
        query: <T>(pathName: string, args?: Record<string, unknown>) => {
          if (pathName === "traces:checkDigestsInternal") {
            return Effect.succeed([] as unknown as T)
          }
          if (pathName === "traces:getTraceInternal") {
            const doc = storedDocs.get(String(args?.["traceId"])) ?? null
            return Effect.succeed(doc as unknown as T)
          }
          return Effect.succeed(null as unknown as T)
        },
        mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
          if (pathName === "traces:upsertTraceInternal") {
            const now = Date.now()
            const doc = { ...(args ?? {}), uploadedMs: now, updatedMs: now }
            storedDocs.set(String(args?.["traceId"]), doc)
            return Effect.succeed({ created: true, doc } as unknown as T)
          }
          return Effect.succeed({ deleted: true } as unknown as T)
        },
        action: <T>() => Effect.succeed(null as unknown as T),
        watchDesktopExec: () => Effect.succeed(null)
      }

      const store = TraceArchiveStore.makeConvex(mockConvex, { encryptionService })
      const sentinel = "CONVEX_CLOUD_KMS_TRACE_SENTINEL_7721"
      const receipt = await Effect.runPromise(
        store.ingestTrace("acct_cloud", {
          rawAtif: sampleAtifJsonl({
            sessionId: "trc-convex-kms",
            userMsg: `Debug ${sentinel}`,
            agentMsg: `Resolved ${sentinel}`
          })
        })
      )

      // Raw Convex document has oa_v2: ciphertext and ZERO plaintext sentinel
      const rawConvexDoc = storedDocs.get(receipt.trace.id)
      assert.isDefined(rawConvexDoc)
      assert.isTrue(isVaultCryptoV2Envelope(rawConvexDoc!["rawAtif"]))
      assert.notInclude(String(rawConvexDoc!["rawAtif"]), sentinel)
      assert.strictEqual(rawConvexDoc!["searchText"], "")

      // Round-trip read decrypts transparently
      const hydrated = await Effect.runPromise(store.getTraceRaw("acct_cloud", receipt.trace.id))
      assert.isNotNull(hydrated)
      assert.include(hydrated!.rawAtif, sentinel)

      // Legacy plaintext Convex doc hydrates cleanly without error
      const legacyPlainRaw = sampleAtifJsonl({
        sessionId: "trc-legacy-convex",
        userMsg: "LEGACY_CONVEX_TRACE_PLAIN_8822",
        agentMsg: "Ok"
      })
      storedDocs.set("trc_legacy_convex", {
        ...rawConvexDoc,
        traceId: "trc_legacy_convex",
        rawAtif: legacyPlainRaw,
        searchText: "LEGACY_CONVEX_TRACE_PLAIN_8822"
      })
      const hydratedLegacy = await Effect.runPromise(
        store.getTraceRaw("acct_cloud", "trc_legacy_convex")
      )
      assert.isNotNull(hydratedLegacy)
      assert.strictEqual(hydratedLegacy!.rawAtif, legacyPlainRaw)
    })
  })

  describe("MemoryLedgerStore (memoryLedger)", () => {
    it("encrypts memoryEvents.text & memoryFacts.text as oa_v2: while preserving hash-chain integrity, legacy hydration, and 423 CMEK kill-switch", async () => {
      const localKms = new LocalDevKmsAdapter({ seed: "memory-ledger-cmek-test" })
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: localKms,
        defaultKeyResource: EXAMPLE_KEK
      })
      const store = MemoryLedgerStore.makeMemory({ encryptionService })
      const accountId = "acct_mem_owner"
      const teamId = "team_mem_enterprise"

      // 1. Write legacy plaintext fact BEFORE team CMEK is registered
      const legacySentinel = "LEGACY_MEMORY_FACT_PLAINTEXT_3001"
      const legacyWrite = await Effect.runPromise(
        store.rememberFact(accountId, {
          scope: "team",
          ownerKey: teamId,
          key: "ops/legacy-runbook",
          text: `Follow ${legacySentinel} during rollouts.`,
          sourceRef: "conv:legacy-1"
        })
      )
      assert.isTrue(legacyWrite.ok)
      assert.include(legacyWrite.fact.text, legacySentinel)

      // 2. Register team CMEK and write + revise sensitive team facts
      await Effect.runPromise(
        encryptionService.registerTeamCmk({
          teamId,
          kmsKeyResource: EXAMPLE_CMEK,
          kmsProvider: "gcp_kms"
        })
      )
      const factSentinelV1 = "SECRET_MEMORY_SENTINEL_V1_818181"
      const factSentinelV2 = "SECRET_MEMORY_SENTINEL_V2_929292"
      const encWrite = await Effect.runPromise(
        store.rememberFact(accountId, {
          scope: "team",
          ownerKey: teamId,
          key: "architecture/kms-policy",
          text: `Customer policy requires ${factSentinelV1} envelope keys.`,
          sourceRef: "conv:cmek-1"
        })
      )
      assert.isTrue(encWrite.ok)
      assert.include(encWrite.fact.text, factSentinelV1)
      assert.include(encWrite.event.text, factSentinelV1)

      const revisedWrite = await Effect.runPromise(
        store.reviseFact(accountId, {
          scope: "team",
          ownerKey: teamId,
          key: "architecture/kms-policy",
          text: `Updated policy requires ${factSentinelV2} with 5-minute DEK TTL.`,
          reason: "update",
          sourceRef: "conv:cmek-2"
        })
      )
      assert.isTrue(revisedWrite.ok)
      assert.include(revisedWrite.fact.text, factSentinelV2)

      // 3. Raw stored memoryEvents.text & memoryFacts.text MUST contain oa_v2: ciphertext and ZERO plaintext sentinels!
      const rawStored = await Effect.runPromise(
        store.getRawStoredForInspection!(accountId, { scope: "team", ownerKey: teamId })
      )
      assert.strictEqual(rawStored.events.length, 3)
      // Event 0 = legacy plaintext; Events 1 & 2 = oa_v2: encrypted
      assert.isFalse(isVaultCryptoV2Envelope(rawStored.events[0]!.text))
      assert.include(rawStored.events[0]!.text, legacySentinel)
      assert.isTrue(isVaultCryptoV2Envelope(rawStored.events[1]!.text))
      assert.isTrue(isVaultCryptoV2Envelope(rawStored.events[2]!.text))
      assert.notInclude(rawStored.events[1]!.text, factSentinelV1)
      assert.notInclude(rawStored.events[2]!.text, factSentinelV2)

      const rawPolicyFacts = rawStored.facts.filter((f) => f.key === "architecture/kms-policy")
      assert.strictEqual(rawPolicyFacts.length, 2)
      for (const rf of rawPolicyFacts) {
        assert.isTrue(isVaultCryptoV2Envelope(rf.text))
        assert.notInclude(rf.text, factSentinelV1)
        assert.notInclude(rf.text, factSentinelV2)
      }

      // 4. Hash-chain verification succeeds cleanly across mixed legacy + encrypted events!
      const verified = await Effect.runPromise(
        store.verifyChain(accountId, { scope: "team", ownerKey: teamId })
      )
      assert.isTrue(verified.ok)
      assert.strictEqual(verified.status, "ok")
      assert.strictEqual(verified.checkedCount, 3)

      // 5. Search decrypts transparently and ranks BOTH legacy and encrypted facts
      const searchAll = await Effect.runPromise(
        store.searchFacts(accountId, { scope: "team", ownerKey: teamId })
      )
      assert.strictEqual(searchAll.facts.length, 2)
      const texts = searchAll.facts.map((r) => r.fact.text)
      assert.isTrue(texts.some((t) => t.includes(legacySentinel)))
      assert.isTrue(texts.some((t) => t.includes(factSentinelV2)))

      const searchQuery = await Effect.runPromise(
        store.searchFacts(accountId, {
          scope: "team",
          ownerKey: teamId,
          query: factSentinelV2
        })
      )
      assert.isAtLeast(searchQuery.facts.length, 1)
      assert.include(searchQuery.facts[0]!.fact.text, factSentinelV2)
      if (searchQuery.facts.length > 1) {
        assert.isAbove(searchQuery.facts[0]!.score, searchQuery.facts[1]!.score)
      }

      // 6. KILL-SWITCH: disable team CMEK + evict DEKs -> reads & verifyChain fail closed with 423 Locked!
      localKms.disableKey(EXAMPLE_CMEK)
      await Effect.runPromise(encryptionService.evictTeamDeks(teamId))

      const searchLockedExit = await Effect.runPromiseExit(
        store.searchFacts(accountId, { scope: "team", ownerKey: teamId })
      )
      const searchLockedErr = extractFailure(searchLockedExit)
      assert.instanceOf(searchLockedErr, MemoryLedgerStoreError)
      assert.strictEqual(searchLockedErr!.status, 423)
      assert.strictEqual(searchLockedErr!.code, "cmk_unavailable")
      assert.instanceOf(searchLockedErr!.cause, CmekUnavailableError)

      const verifyLockedExit = await Effect.runPromiseExit(
        store.verifyChain(accountId, { scope: "team", ownerKey: teamId })
      )
      const verifyLockedErr = extractFailure(verifyLockedExit)
      assert.instanceOf(verifyLockedErr, MemoryLedgerStoreError)
      assert.strictEqual(verifyLockedErr!.status, 423)
      assert.instanceOf(verifyLockedErr!.cause, CmekUnavailableError)

      // 7. Re-enable CMEK -> search, verifyChain, and forgetFact recover cleanly!
      localKms.enableKey(EXAMPLE_CMEK)
      const recoveredVerify = await Effect.runPromise(
        store.verifyChain(accountId, { scope: "team", ownerKey: teamId })
      )
      assert.isTrue(recoveredVerify.ok)

      const forgetRes = await Effect.runPromise(
        store.forgetFact(accountId, {
          scope: "team",
          ownerKey: teamId,
          key: "architecture/kms-policy",
          sourceRef: "conv:cmek-forget"
        })
      )
      assert.isTrue(forgetRes.ok)
      assert.isTrue(forgetRes.chainVerified)
      assert.strictEqual(forgetRes.redactedEventCount, 2)
    })

    it("encrypts account-scoped memory facts when Cloud KMS is active", async () => {
      const { provider } = makeSimulatedCloudKmsProvider("memory-cloud-kms-seed")
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: provider,
        defaultKeyResource: EXAMPLE_KEK
      })
      const store = MemoryLedgerStore.makeMemory({ encryptionService })
      const sentinel = "ACCOUNT_CLOUD_KMS_MEM_SENTINEL_5544"

      await Effect.runPromise(
        store.rememberFact("acct_kms_user", {
          scope: "user",
          key: "preferences/editor",
          text: `User prefers ${sentinel} workflow.`,
          sourceRef: "conv:u1"
        })
      )

      const raw = await Effect.runPromise(
        store.getRawStoredForInspection!("acct_kms_user", { scope: "user" })
      )
      assert.strictEqual(raw.facts.length, 1)
      assert.isTrue(isVaultCryptoV2Envelope(raw.facts[0]!.text))
      assert.isTrue(isVaultCryptoV2Envelope(raw.events[0]!.text))
      assert.notInclude(raw.facts[0]!.text, sentinel)
      assert.notInclude(raw.events[0]!.text, sentinel)

      const found = await Effect.runPromise(
        store.searchFacts("acct_kms_user", { scope: "user", query: sentinel })
      )
      assert.strictEqual(found.facts.length, 1)
      assert.include(found.facts[0]!.fact.text, sentinel)
    })
  })

  describe("SessionUploadStore (sessionUploads)", () => {
    it("encrypts uploaded disk bytes & extracted text as oa_v2:, hydrates legacy plaintext files, and fails closed 423 Locked when team CMEK is disabled", async () => {
      const storageRoot = await makeTempDir("oa-session-upload-kms-")
      const localKms = new LocalDevKmsAdapter({ seed: "session-upload-cmek-test" })
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: localKms,
        defaultKeyResource: EXAMPLE_KEK
      })
      const docText = DocumentText.make()
      const store = SessionUploadStore.make({
        storageRoot,
        documentText: docText,
        encryptionService
      })
      const accountId = "acct_upload_owner"
      const sessionId = "sess_upload_kms_1"
      const teamId = "team_upload_enterprise"

      // 1. Save a legacy plaintext upload BEFORE team CMEK is registered
      const legacySentinel = "LEGACY_UPLOAD_PLAINTEXT_SENTINEL_2001"
      const legacyBytes = new TextEncoder().encode(`Release notes: ${legacySentinel}\n`)
      const legacySaved = await Effect.runPromise(
        store.saveUpload({
          accountId,
          sessionId,
          fileName: "legacy-notes.txt",
          mimeType: "text/plain",
          bytes: legacyBytes,
          teamId
        })
      )
      const rawLegacyDisk = await fs.readFile(legacySaved.diskPath, "utf8")
      assert.isFalse(isVaultCryptoV2Envelope(rawLegacyDisk))
      assert.include(rawLegacyDisk, legacySentinel)

      // 2. Register team CMEK and upload a confidential document
      await Effect.runPromise(
        encryptionService.registerTeamCmk({
          teamId,
          kmsKeyResource: EXAMPLE_CMEK,
          kmsProvider: "gcp_kms"
        })
      )
      const secretSentinel = "CONFIDENTIAL_UPLOAD_SENTINEL_733199"
      const secretText = `Board strategy memo: ${secretSentinel}\nKeep strictly encrypted at rest.`
      const secretBytes = new TextEncoder().encode(secretText)
      const encSaved = await Effect.runPromise(
        store.saveUpload({
          accountId,
          sessionId,
          fileName: "board-memo.txt",
          mimeType: "text/plain",
          bytes: secretBytes,
          teamId
        })
      )
      assert.isTrue(encSaved.encrypted)
      assert.include(encSaved.attachment.extractedText ?? "", secretSentinel)

      // 3. Raw disk bytes AND stored extractedText MUST be oa_v2: ciphertext with ZERO plaintext!
      const rawDiskBytes = await fs.readFile(encSaved.diskPath, "utf8")
      assert.isTrue(isVaultCryptoV2Envelope(rawDiskBytes))
      assert.notInclude(rawDiskBytes, secretSentinel)

      // Verify ephemeral extraction temp file was cleaned up (zero plaintext files left on disk!)
      const sessionDirEntries = await fs.readdir(path.dirname(encSaved.diskPath))
      assert.isFalse(sessionDirEntries.some((name) => name.includes(".extract.tmp")))

      const rawMeta = await Effect.runPromise(
        store.getRawStoredUploadForInspection!(accountId, sessionId, encSaved.uploadId)
      )
      assert.isNotNull(rawMeta)
      assert.isTrue(rawMeta!.encrypted)
      assert.isTrue(isVaultCryptoV2Envelope(rawMeta!.storedExtractedText))
      assert.notInclude(String(rawMeta!.storedExtractedText), secretSentinel)

      // 4. Round-trip reads return exact original bytes and extracted text for BOTH legacy and encrypted uploads
      const readEnc = await Effect.runPromise(
        store.readUploadBytes(accountId, sessionId, encSaved.uploadId)
      )
      assert.isNotNull(readEnc)
      assert.strictEqual(Buffer.from(readEnc!.bytes).toString("utf8"), secretText)

      const getEnc = await Effect.runPromise(
        store.getUpload(accountId, sessionId, encSaved.uploadId)
      )
      assert.isNotNull(getEnc)
      assert.include(getEnc!.attachment.extractedText ?? "", secretSentinel)

      const readLegacy = await Effect.runPromise(
        store.readUploadBytes(accountId, sessionId, legacySaved.uploadId)
      )
      assert.isNotNull(readLegacy)
      assert.include(Buffer.from(readLegacy!.bytes).toString("utf8"), legacySentinel)

      const listed = await Effect.runPromise(store.listSessionUploads(accountId, sessionId))
      assert.strictEqual(listed.length, 2)
      assert.isTrue(listed.some((a) => (a.extractedText ?? "").includes(legacySentinel)))
      assert.isTrue(listed.some((a) => (a.extractedText ?? "").includes(secretSentinel)))

      // 5. KILL-SWITCH: disable team CMEK + evict DEKs -> reads fail closed with 423 Locked (CmekUnavailableError)!
      localKms.disableKey(EXAMPLE_CMEK)
      await Effect.runPromise(encryptionService.evictTeamDeks(teamId))

      const bytesLockedExit = await Effect.runPromiseExit(
        store.readUploadBytes(accountId, sessionId, encSaved.uploadId)
      )
      const bytesLockedErr = extractFailure(bytesLockedExit)
      assert.instanceOf(bytesLockedErr, SessionUploadError)
      assert.strictEqual(bytesLockedErr!.status, 423)
      assert.strictEqual(bytesLockedErr!.code, "cmk_unavailable")
      assert.instanceOf(bytesLockedErr!.cause, CmekUnavailableError)

      const metaLockedExit = await Effect.runPromiseExit(
        store.getUpload(accountId, sessionId, encSaved.uploadId)
      )
      const metaLockedErr = extractFailure(metaLockedExit)
      assert.instanceOf(metaLockedErr, SessionUploadError)
      assert.strictEqual(metaLockedErr!.status, 423)
      assert.instanceOf(metaLockedErr!.cause, CmekUnavailableError)

      // Legacy plaintext upload STILL reads cleanly while CMEK is disabled
      const legacyStillReadable = await Effect.runPromise(
        store.readUploadBytes(accountId, sessionId, legacySaved.uploadId)
      )
      assert.isNotNull(legacyStillReadable)
      assert.include(Buffer.from(legacyStillReadable!.bytes).toString("utf8"), legacySentinel)

      // 6. Re-enable CMEK -> encrypted upload bytes & metadata recover cleanly
      localKms.enableKey(EXAMPLE_CMEK)
      const recoveredBytes = await Effect.runPromise(
        store.readUploadBytes(accountId, sessionId, encSaved.uploadId)
      )
      assert.isNotNull(recoveredBytes)
      assert.strictEqual(Buffer.from(recoveredBytes!.bytes).toString("utf8"), secretText)
    })

    it("encrypts account-scoped uploads on disk when Cloud KMS is active", async () => {
      const storageRoot = await makeTempDir("oa-session-upload-cloud-kms-")
      const { provider } = makeSimulatedCloudKmsProvider("upload-cloud-kms-seed")
      const encryptionService = makeEncryptionKeyService({
        kmsProvider: provider,
        defaultKeyResource: EXAMPLE_KEK
      })
      const store = SessionUploadStore.make({
        storageRoot,
        documentText: DocumentText.make(),
        encryptionService
      })

      const sentinel = "CLOUD_KMS_UPLOAD_BINARY_SENTINEL_6161"
      const payload = new TextEncoder().encode(`Payload: ${sentinel}`)
      const saved = await Effect.runPromise(
        store.saveUpload({
          accountId: "acct_cloud_upload",
          sessionId: "sess_cloud_1",
          fileName: "spec.md",
          mimeType: "text/markdown",
          bytes: payload
        })
      )
      assert.isTrue(saved.encrypted)
      const diskContent = await fs.readFile(saved.diskPath, "utf8")
      assert.isTrue(isVaultCryptoV2Envelope(diskContent))
      assert.notInclude(diskContent, sentinel)

      const roundTrip = await Effect.runPromise(
        store.readUploadBytes("acct_cloud_upload", "sess_cloud_1", saved.uploadId)
      )
      assert.isNotNull(roundTrip)
      assert.strictEqual(Buffer.from(roundTrip!.bytes).toString("utf8"), `Payload: ${sentinel}`)
    })
  })
})
