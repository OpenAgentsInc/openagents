// Firm reason: 6 (Wave E2 raw-disk inspection drill & unit tests for Layer 1 Local Device Encryption at Rest across Desktop SQLite and Agent JSONL stores).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import {
  isLocalEncryptedField,
  openLocalField,
  readSanitizedTranscriptMirror,
  sealLocalField,
  VerifiedMemoryLedger,
  writeSanitizedTranscriptMirror
} from "@openagentsinc/agent"
import {
  DesktopLocalKeyManager,
  type LocalKeySafeStorage
} from "./localEncryptionKeyManager.ts"
import { createLocalProjectsStore } from "./localProjectsStore.ts"
import { createLocalTranscriptsStore } from "./localTranscriptsStore.ts"
import { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

function makeMockSafeStorage(available = true, secretSeed = "os-keychain-master-wrap"): LocalKeySafeStorage {
  const wrapKey = crypto.createHash("sha256").update(secretSeed).digest()
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv("aes-256-gcm", wrapKey, iv, { authTagLength: 16 })
      const ct = Buffer.concat([c.update(plainText, "utf8"), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), ct])
    },
    decryptString: (encrypted: Buffer) => {
      const iv = encrypted.subarray(0, 12)
      const tag = encrypted.subarray(12, 28)
      const ct = encrypted.subarray(28)
      const d = crypto.createDecipheriv("aes-256-gcm", wrapKey, iv, { authTagLength: 16 })
      d.setAuthTag(tag)
      return Buffer.concat([d.update(ct), d.final()]).toString("utf8")
    }
  }
}

function readAllRawBytesForFileAndSidecars(filePath: string): Buffer {
  const chunks: Array<Buffer> = []
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    if (fs.existsSync(candidate)) {
      chunks.push(fs.readFileSync(candidate))
    }
  }
  return Buffer.concat(chunks)
}

function assertZeroSentinelBytesOnDisk(filePath: string, sentinels: ReadonlyArray<string>): void {
  const raw = readAllRawBytesForFileAndSidecars(filePath)
  expect(raw.byteLength).toBeGreaterThan(0)
  const utf8View = raw.toString("utf8")
  const latin1View = raw.toString("latin1")
  for (const sentinel of sentinels) {
    expect(raw.includes(Buffer.from(sentinel, "utf8")), `Raw bytes of ${path.basename(filePath)} leaked ${sentinel}`).toBe(false)
    expect(utf8View.includes(sentinel), `UTF-8 strings of ${path.basename(filePath)} leaked ${sentinel}`).toBe(false)
    expect(latin1View.includes(sentinel), `Latin1 bytes of ${path.basename(filePath)} leaked ${sentinel}`).toBe(false)
  }
}

describe("Wave E2: Layer 1 Local Device Encryption at Rest", () => {
  it("DesktopLocalKeyManager wraps DLMK via safeStorage (0700/0600), derives domain-separated HKDF subkeys, fails closed without keyring, and zeroizes on dispose()", () => {
    const tmp = makeTempDir("oa-dlmk-mgr-")
    const keyFilePath = path.join(tmp, "config", "local-dlmk.enc")
    const mockSS = makeMockSafeStorage(true)

    // Fail closed when safeStorage is unavailable and no passphrase/testKey is supplied
    expect(
      () => new DesktopLocalKeyManager({ safeStorage: makeMockSafeStorage(false), keyFilePath })
    ).toThrow(/Desktop local at-rest encryption unavailable/)

    const mgr1 = new DesktopLocalKeyManager({ safeStorage: mockSS, keyFilePath })
    expect(mgr1.mode).toBe("safe_storage")
    expect(fs.existsSync(keyFilePath)).toBe(true)
    if (process.platform !== "win32") {
      expect(fs.statSync(path.dirname(keyFilePath)).mode & 0o777).toBe(0o700)
      expect(fs.statSync(keyFilePath).mode & 0o777).toBe(0o600)
    }

    const kProjects = Buffer.from(mgr1.deriveStoreKey("projects.sqlite"))
    const kTranscripts = Buffer.from(mgr1.deriveStoreKey("transcripts.sqlite"))
    const kMcp = Buffer.from(mgr1.deriveStoreKey("mcp-and-reviews.sqlite"))
    const kMemory = Buffer.from(mgr1.deriveStoreKey("memory/events.jsonl"))
    expect(kProjects.byteLength).toBe(32)
    expect(kProjects.equals(kTranscripts)).toBe(false)
    expect(kProjects.equals(kMcp)).toBe(false)
    expect(kTranscripts.equals(kMemory)).toBe(false)

    // Reopening from wrapped file reproduces identical derived store subkeys
    const mgr2 = new DesktopLocalKeyManager({ safeStorage: mockSS, keyFilePath })
    expect(Buffer.from(mgr2.deriveStoreKey("projects.sqlite")).equals(kProjects)).toBe(true)
    expect(Buffer.from(mgr2.deriveStoreKey("transcripts.sqlite")).equals(kTranscripts)).toBe(true)

    // Dispose zeroizes RAM subkeys and refuses subsequent derivation or encryption
    const liveSubkeyRef = mgr1.deriveStoreKey("projects.sqlite")
    mgr1.dispose()
    expect(mgr1.isDisposed()).toBe(true)
    expect(liveSubkeyRef.every((b) => b === 0)).toBe(true)
    expect(() => mgr1.deriveStoreKey("projects.sqlite")).toThrow(/disposed/i)
    expect(() => sealLocalField(liveSubkeyRef, "aad", "secret")).toThrow(/zeroized/i)
    mgr2.dispose()
  })

  it("supports headless passphrase derivation via scryptSync(N=131072, r=8, p=1) and enforces AAD & tag integrity", () => {
    const tmp = makeTempDir("oa-dlmk-passphrase-")
    const keyFilePath = path.join(tmp, "local-dlmk.enc")
    const mgrA = new DesktopLocalKeyManager({
      safeStorage: makeMockSafeStorage(false),
      keyFilePath,
      passphrase: "correct-horse-battery-staple"
    })
    const mgrB = new DesktopLocalKeyManager({
      safeStorage: makeMockSafeStorage(false),
      keyFilePath,
      passphrase: "correct-horse-battery-staple"
    })
    const mgrWrong = new DesktopLocalKeyManager({
      safeStorage: makeMockSafeStorage(false),
      keyFilePath,
      passphrase: "wrong-passphrase"
    })

    const subA = mgrA.deriveStoreKey("projects.sqlite")
    const subB = mgrB.deriveStoreKey("projects.sqlite")
    const subWrong = mgrWrong.deriveStoreKey("projects.sqlite")
    expect(Buffer.from(subA).equals(Buffer.from(subB))).toBe(true)
    expect(Buffer.from(subA).equals(Buffer.from(subWrong))).toBe(false)

    const sealed = sealLocalField(subA, "projects.sqlite\0local_projects\0p1", "top-secret")
    expect(sealed.startsWith("oa_loc1:")).toBe(true)
    expect(openLocalField(subB, "projects.sqlite\0local_projects\0p1", sealed)).toBe("top-secret")
    // Wrong key refused
    expect(() => openLocalField(subWrong, "projects.sqlite\0local_projects\0p1", sealed)).toThrow()
    // Wrong AAD refused
    expect(() => openLocalField(subB, "projects.sqlite\0local_projects\0p2", sealed)).toThrow()
    // Tampered ciphertext refused
    const parts = sealed.split(":")
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]!.slice(0, -1)}${parts[3]!.endsWith("A") ? "B" : "A"}`
    expect(() => openLocalField(subB, "projects.sqlite\0local_projects\0p1", tampered)).toThrow()
    // Truncated IV/tag refused
    expect(() => openLocalField(subB, "projects.sqlite\0local_projects\0p1", `oa_loc1:AAAA:${parts[2]}:${parts[3]}`)).toThrow()

    mgrA.dispose()
    mgrB.dispose()
    mgrWrong.dispose()
  })

  it("RAW-DISK INSPECTION DRILL: writes unique sentinels across all 5 Desktop/Agent stores, verifies ZERO plaintext bytes on disk, verifies lossless reopen, and rejects wrong key & tampering", () => {
    const tmp = makeTempDir("oa-wave-e2-raw-disk-drill-")
    const keyFilePath = path.join(tmp, ".config", "openagents", "local-dlmk.enc")
    const projectsDbPath = path.join(tmp, "projects", "projects.sqlite")
    const transcriptsDbPath = path.join(tmp, "transcripts", "transcripts.sqlite")
    const mcpDbPath = path.join(tmp, "desktop", "mcp-and-reviews.sqlite")
    const memoryLogPath = path.join(tmp, "memory", "events.jsonl")
    const projectsMirrorRoot = path.join(tmp, "mirror-projects")
    const workspaceRoot = path.join(tmp, "workspace-alpha")
    fs.mkdirSync(workspaceRoot, { recursive: true })

    const S_PROJECT = "SENTINEL_PROJECT_SECRET_9823"
    const S_LIB = "SENTINEL_LIBRARY_ARTIFACT_6194"
    const S_WORK = "SENTINEL_WORK_ITEM_8421"
    const S_ROUTINE = "SENTINEL_ROUTINE_PROMPT_2057"
    const S_TRANSCRIPT = "SENTINEL_TRANSCRIPT_PHRASE_7741"
    const S_SEGMENT = "SENTINEL_TRANSCRIPT_SEG_7742"
    const S_REVIEW = "SENTINEL_REVIEW_BODY_5512"
    const S_EXT_SESS = "SENTINEL_EXTERNAL_SESSION_5513"
    const S_MEMORY = "SENTINEL_MEMORY_FACT_4410"
    const S_CHAT_USER = "SENTINEL_CHAT_TURN_3309"
    const S_CHAT_TOOL = "SENTINEL_CHAT_TOOL_ARG_3310"

    const ALL_SENTINELS = [
      S_PROJECT,
      S_LIB,
      S_WORK,
      S_ROUTINE,
      S_TRANSCRIPT,
      S_SEGMENT,
      S_REVIEW,
      S_EXT_SESS,
      S_MEMORY,
      S_CHAT_USER,
      S_CHAT_TOOL
    ]

    const mockSS = makeMockSafeStorage(true)
    const km1 = new DesktopLocalKeyManager({ safeStorage: mockSS, keyFilePath })

    // 1. Write to LocalProjectsStore
    const projectsStore = createLocalProjectsStore(projectsDbPath, {
      localKey: km1.deriveStoreKey("projects.sqlite")
    })
    const proj = projectsStore.createProject({
      name: `Project ${S_PROJECT}`,
      folders: [`/private/${S_PROJECT}/repo`],
      instructions: `Keep ${S_PROJECT} strictly confidential.`
    })
    const lib = projectsStore.upsertLibraryItem({
      projectId: proj.projectId,
      title: `Spec ${S_LIB}`,
      kind: "spec",
      content: `Detailed architecture body containing ${S_LIB}`
    })
    const work = projectsStore.upsertWorkItem({
      projectId: proj.projectId,
      title: `Deliver ${S_WORK}`,
      kind: "milestone",
      state: "in_progress"
    })
    const routine = projectsStore.upsertRoutine({
      projectId: proj.projectId,
      name: `Nightly ${S_ROUTINE}`,
      scheduleCron: "0 3 * * *",
      prompt: `Audit ${S_ROUTINE} daily`,
      cwd: `/private/${S_ROUTINE}/cwd`
    })
    projectsStore.close()

    // 2. Write to LocalTranscriptsStore
    const txStore = createLocalTranscriptsStore(transcriptsDbPath, {
      localKey: km1.deriveStoreKey("transcripts.sqlite")
    })
    const tx = txStore.saveTranscript({
      source: "meeting",
      modelTier: "cohere-transcribe-2-nano",
      language: "en",
      text: `Confidential meeting summary: ${S_TRANSCRIPT}`,
      segments: [{ startMs: 0, endMs: 1500, text: `Segment phrase ${S_SEGMENT}` }],
      durationMs: 1500
    })
    txStore.close()

    // 3. Write to DesktopMcpAndReviewStore
    const mcpStore = new DesktopMcpAndReviewStore({
      dbPath: mcpDbPath,
      cipher: mockSS,
      localKey: km1.deriveStoreKey("mcp-and-reviews.sqlite")
    })
    const comment = mcpStore.addDiffComment({
      repoRoot: workspaceRoot,
      filePath: `src/secret/${S_REVIEW}.ts`,
      line: 42,
      body: `Review finding: ${S_REVIEW}`,
      author: "user",
      authorName: `Reviewer ${S_REVIEW}`
    })
    const extSess = mcpStore.upsertExternalSession({
      harness: "claude",
      externalSessionId: `ext_id_${S_EXT_SESS}`,
      workspacePath: `/private/${S_EXT_SESS}`,
      title: `Session ${S_EXT_SESS}`,
      status: "active",
      targetBranch: `feat/${S_EXT_SESS}`
    })
    mcpStore.close()

    // 4. Write to VerifiedMemoryLedger (`memory/events.jsonl`)
    const memoryLedger = new VerifiedMemoryLedger(memoryLogPath, {
      localEncryptionKey: km1.deriveStoreKey("memory/events.jsonl")
    })
    const memReceipt = memoryLedger.remember({
      key: `fact_${S_MEMORY}`,
      value: `Verified memory payload: ${S_MEMORY}`,
      scope: "project",
      projectRoot: workspaceRoot
    })
    expect(memReceipt.ok).toBe(true)

    // 5. Write to sanitized transcript mirror (`projects/<slug>/transcripts/<id>.jsonl`)
    const mirror = writeSanitizedTranscriptMirror({
      workspaceRoot,
      conversationId: "conv_e2_drill",
      projectsRoot: projectsMirrorRoot,
      localEncryptionKey: km1.deriveStoreKey("transcripts/mirrors.jsonl"),
      entries: [
        { role: "user", text: `User prompt containing ${S_CHAT_USER}` },
        {
          role: "assistant",
          text: `Assistant reply about ${S_CHAT_USER}`,
          toolCalls: [{ name: "inspect_secret", arguments: { query: S_CHAT_TOOL } }]
        }
      ]
    })

    km1.dispose()

    // ---- RAW DISK INSPECTION: ZERO SENTINELS ANYWHERE ON DISK ----
    assertZeroSentinelBytesOnDisk(projectsDbPath, ALL_SENTINELS)
    assertZeroSentinelBytesOnDisk(transcriptsDbPath, ALL_SENTINELS)
    assertZeroSentinelBytesOnDisk(mcpDbPath, ALL_SENTINELS)
    assertZeroSentinelBytesOnDisk(memoryLogPath, ALL_SENTINELS)
    assertZeroSentinelBytesOnDisk(mirror.transcriptPath, ALL_SENTINELS)

    // Confirm encrypted envelopes are actually present in raw files
    expect(fs.readFileSync(memoryLogPath, "utf8")).toContain("oa_loc1:")
    expect(fs.readFileSync(mirror.transcriptPath, "utf8")).toContain("oa_loc1:")

    // ---- REOPEN WITH SAME DLMK -> 100% LOSSLESS DECRYPTION ----
    const km2 = new DesktopLocalKeyManager({ safeStorage: mockSS, keyFilePath })

    const reopenedProjects = createLocalProjectsStore(projectsDbPath, {
      localKey: km2.deriveStoreKey("projects.sqlite")
    })
    expect(reopenedProjects.getProject(proj.projectId)?.name).toBe(`Project ${S_PROJECT}`)
    expect(reopenedProjects.getProject(proj.projectId)?.instructions).toContain(S_PROJECT)
    expect(reopenedProjects.getProject(proj.projectId)?.folders).toEqual([`/private/${S_PROJECT}/repo`])
    expect(reopenedProjects.listLibraryItems(proj.projectId)[0]?.content).toContain(S_LIB)
    expect(reopenedProjects.listLibraryItems(proj.projectId)[0]?.itemId).toBe(lib.itemId)
    expect(reopenedProjects.listWorkItems(proj.projectId)[0]?.title).toContain(S_WORK)
    expect(reopenedProjects.listWorkItems(proj.projectId)[0]?.workItemId).toBe(work.workItemId)
    expect(reopenedProjects.listRoutines(proj.projectId)[0]?.prompt).toContain(S_ROUTINE)
    expect(reopenedProjects.listRoutines(proj.projectId)[0]?.routineId).toBe(routine.routineId)
    reopenedProjects.close()

    const reopenedTx = createLocalTranscriptsStore(transcriptsDbPath, {
      localKey: km2.deriveStoreKey("transcripts.sqlite")
    })
    const gotTx = reopenedTx.getTranscript(tx.transcriptId)
    expect(gotTx?.text).toContain(S_TRANSCRIPT)
    expect(gotTx?.segments[0]?.text).toContain(S_SEGMENT)
    expect(reopenedTx.searchTranscripts(S_TRANSCRIPT)).toHaveLength(1)
    expect(reopenedTx.searchTranscripts(S_SEGMENT)).toHaveLength(1)
    reopenedTx.close()

    const reopenedMcp = new DesktopMcpAndReviewStore({
      dbPath: mcpDbPath,
      cipher: mockSS,
      localKey: km2.deriveStoreKey("mcp-and-reviews.sqlite")
    })
    const comments = reopenedMcp.listDiffComments({ repoRoot: workspaceRoot })
    expect(comments).toHaveLength(1)
    expect(comments[0]?.id).toBe(comment.id)
    expect(comments[0]?.body).toBe(`Review finding: ${S_REVIEW}`)
    expect(comments[0]?.filePath).toBe(`src/secret/${S_REVIEW}.ts`)
    const extSessions = reopenedMcp.listExternalSessions()
    expect(extSessions).toHaveLength(1)
    expect(extSessions[0]?.id).toBe(extSess.id)
    expect(extSessions[0]?.title).toBe(`Session ${S_EXT_SESS}`)
    expect(extSessions[0]?.targetBranch).toBe(`feat/${S_EXT_SESS}`)
    reopenedMcp.close()

    const reopenedMem = new VerifiedMemoryLedger(memoryLogPath, {
      localEncryptionKey: km2.deriveStoreKey("memory/events.jsonl")
    })
    const verifiedMem = reopenedMem.verifyAndLoad()
    expect(verifiedMem.ok).toBe(true)
    expect(verifiedMem.events).toHaveLength(1)
    expect(verifiedMem.events[0]?.value).toContain(S_MEMORY)
    expect(reopenedMem.search(S_MEMORY).matches).toHaveLength(1)

    const readRows = readSanitizedTranscriptMirror(mirror.transcriptPath, {
      localEncryptionKey: km2.deriveStoreKey("transcripts/mirrors.jsonl")
    })
    expect(readRows).toHaveLength(2)
    expect(readRows[0]?.text).toContain(S_CHAT_USER)
    expect(readRows[1]?.toolCalls?.[0]?.argsSummary).toContain(S_CHAT_TOOL)

    // ---- WRONG-KEY & TAMPER REFUSAL (FAIL CLOSED) ----
    const wrongKm = new DesktopLocalKeyManager({ testKey: crypto.randomBytes(32) })

    const wrongProjects = createLocalProjectsStore(projectsDbPath, {
      localKey: wrongKm.deriveStoreKey("projects.sqlite")
    })
    expect(() => wrongProjects.getProject(proj.projectId)).toThrow()
    wrongProjects.close()

    const wrongTx = createLocalTranscriptsStore(transcriptsDbPath, {
      localKey: wrongKm.deriveStoreKey("transcripts.sqlite")
    })
    expect(() => wrongTx.getTranscript(tx.transcriptId)).toThrow()
    wrongTx.close()

    const wrongMcp = new DesktopMcpAndReviewStore({
      dbPath: mcpDbPath,
      cipher: mockSS,
      localKey: wrongKm.deriveStoreKey("mcp-and-reviews.sqlite")
    })
    expect(() => wrongMcp.listDiffComments({ repoRoot: workspaceRoot })).toThrow()
    wrongMcp.close()

    const wrongMem = new VerifiedMemoryLedger(memoryLogPath, {
      localEncryptionKey: wrongKm.deriveStoreKey("memory/events.jsonl")
    })
    expect(wrongMem.verifyAndLoad().ok).toBe(false)

    expect(() =>
      readSanitizedTranscriptMirror(mirror.transcriptPath, {
        localEncryptionKey: wrongKm.deriveStoreKey("transcripts/mirrors.jsonl")
      })
    ).toThrow()

    // Tamper ciphertext directly in SQLite and verify authentication failure
    const tamperDb = new DatabaseSync(projectsDbPath)
    const rawRow = tamperDb
      .prepare("SELECT instructions FROM local_projects WHERE project_id = ?")
      .get(proj.projectId) as { instructions: string }
    expect(isLocalEncryptedField(rawRow.instructions)).toBe(true)
    const flipped =
      rawRow.instructions.slice(0, -1) + (rawRow.instructions.endsWith("A") ? "B" : "A")
    tamperDb
      .prepare("UPDATE local_projects SET instructions = ? WHERE project_id = ?")
      .run(flipped, proj.projectId)
    tamperDb.close()

    const tamperedProjects = createLocalProjectsStore(projectsDbPath, {
      localKey: km2.deriveStoreKey("projects.sqlite")
    })
    expect(() => tamperedProjects.getProject(proj.projectId)).toThrow()
    tamperedProjects.close()

    km2.dispose()
    wrongKm.dispose()
  })

  it("transparently hydrates and migrates pre-existing legacy plaintext rows across SQLite and JSONL stores", () => {
    const tmp = makeTempDir("oa-wave-e2-legacy-migrate-")
    const projectsDbPath = path.join(tmp, "projects.sqlite")
    const transcriptsDbPath = path.join(tmp, "transcripts.sqlite")
    const mcpDbPath = path.join(tmp, "mcp.sqlite")
    const memoryLogPath = path.join(tmp, "events.jsonl")

    // 1. Seed legacy plaintext rows without encryption keys
    const legacyProj = createLocalProjectsStore(projectsDbPath)
    const p = legacyProj.createProject({
      name: "Legacy Plain Project",
      instructions: "LEGACY_PLAINTEXT_INSTRUCTIONS_101"
    })
    legacyProj.close()

    const legacyTx = createLocalTranscriptsStore(transcriptsDbPath)
    const t = legacyTx.saveTranscript({
      source: "dictation",
      modelTier: "cohere-transcribe-2-nano",
      text: "LEGACY_PLAINTEXT_TRANSCRIPT_202"
    })
    legacyTx.close()

    const legacyMcp = new DesktopMcpAndReviewStore({ dbPath: mcpDbPath })
    const c = legacyMcp.addDiffComment({
      repoRoot: tmp,
      filePath: "src/legacy.ts",
      line: 7,
      body: "LEGACY_PLAINTEXT_COMMENT_303"
    })
    legacyMcp.close()

    const legacyMem = new VerifiedMemoryLedger(memoryLogPath)
    expect(legacyMem.remember({ key: "legacy_k", value: "LEGACY_PLAINTEXT_MEMORY_404", scope: "user" }).ok).toBe(true)

    // 2. Reopen with DesktopLocalKeyManager active -> seamless hydration + automatic encryption migration
    const km = new DesktopLocalKeyManager({ testKey: crypto.randomBytes(32) })

    const encProj = createLocalProjectsStore(projectsDbPath, {
      localKey: km.deriveStoreKey("projects.sqlite")
    })
    expect(encProj.getProject(p.projectId)?.instructions).toBe("LEGACY_PLAINTEXT_INSTRUCTIONS_101")
    encProj.close()

    const checkProjDb = new DatabaseSync(projectsDbPath, { readOnly: true })
    const projRow = checkProjDb
      .prepare("SELECT instructions FROM local_projects WHERE project_id = ?")
      .get(p.projectId) as { instructions: string }
    checkProjDb.close()
    expect(isLocalEncryptedField(projRow.instructions)).toBe(true)

    const encTx = createLocalTranscriptsStore(transcriptsDbPath, {
      localKey: km.deriveStoreKey("transcripts.sqlite")
    })
    expect(encTx.getTranscript(t.transcriptId)?.text).toBe("LEGACY_PLAINTEXT_TRANSCRIPT_202")
    encTx.close()

    const checkTxDb = new DatabaseSync(transcriptsDbPath, { readOnly: true })
    const txRow = checkTxDb
      .prepare("SELECT text FROM local_transcripts WHERE transcript_id = ?")
      .get(t.transcriptId) as { text: string }
    checkTxDb.close()
    expect(isLocalEncryptedField(txRow.text)).toBe(true)

    const encMcp = new DesktopMcpAndReviewStore({
      dbPath: mcpDbPath,
      localKey: km.deriveStoreKey("mcp-and-reviews.sqlite")
    })
    expect(encMcp.listDiffComments({ repoRoot: tmp })[0]?.body).toBe("LEGACY_PLAINTEXT_COMMENT_303")
    encMcp.close()

    const checkMcpDb = new DatabaseSync(mcpDbPath, { readOnly: true })
    const mcpRow = checkMcpDb
      .prepare("SELECT body FROM diff_comments WHERE id = ?")
      .get(c.id) as { body: string }
    checkMcpDb.close()
    expect(isLocalEncryptedField(mcpRow.body)).toBe(true)

    const encMem = new VerifiedMemoryLedger(memoryLogPath, {
      localEncryptionKey: km.deriveStoreKey("memory/events.jsonl")
    })
    expect(encMem.verifyAndLoad().ok).toBe(true)
    expect(encMem.listActiveFacts().facts[0]?.value).toBe("LEGACY_PLAINTEXT_MEMORY_404")
    // Appending a new event re-seals all events on disk under localEncryptionKey
    expect(encMem.remember({ key: "new_k", value: "NEW_ENCRYPTED_MEMORY_505", scope: "user" }).ok).toBe(true)
    assertZeroSentinelBytesOnDisk(memoryLogPath, [
      "LEGACY_PLAINTEXT_MEMORY_404",
      "NEW_ENCRYPTED_MEMORY_505"
    ])
    expect(encMem.verifyAndLoad().events).toHaveLength(2)

    km.dispose()
  })
})
