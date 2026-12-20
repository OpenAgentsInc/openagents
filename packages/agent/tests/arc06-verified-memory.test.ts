import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { SpeculativeCompactionOrchestrator } from "../src/speculativeCompaction.ts"
import {
  MAX_ACTIVE_MEMORY_INDEX_LINES,
  VerifiedMemoryLedger
} from "../src/verifiedMemory.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("ARC-06 (#14949) — Two-Phase Ranked Pointer Memory Index & Speculative Encrypted Items", () => {
  it("1. enforces write-time lint: rejects secrets, spills multi-KB/multiline blobs into Stage-2 topics, and scrubs both on forget()", () => {
    const root = makeTempDir("arc06-agent-mem-")
    const encKey = crypto.randomBytes(32)
    const ledger = new VerifiedMemoryLedger(path.join(root, "events.jsonl"), {
      localEncryptionKey: encKey
    })

    const secretWrite = ledger.remember({
      scope: "project",
      projectRoot: root,
      key: "service_jwt",
      value: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlMTIzNDU2"
    })
    expect(secretWrite.ok).toBe(false)
    expect(secretWrite.error).toContain("secret pattern")

    const multiKbRunbook = [
      "Additive database migration checklist for distributed shards:",
      ...Array.from(
        { length: 60 },
        (_, idx) => `Step ${idx + 1}: Backfill shadow column batch_${idx} with bounded lock timeout.`
      )
    ].join("\n")
    expect(multiKbRunbook.length).toBeGreaterThan(3_000)

    const saved = ledger.remember({
      scope: "project",
      projectRoot: root,
      key: "migration_runbook",
      topic: "migrations",
      value: multiKbRunbook
    })
    expect(saved.ok).toBe(true)

    // Stage-1 active section renders concise 1-line pointer, never raw multi-KB text
    const stage1 = ledger.buildActiveMemorySection({ projectRoot: root })
    expect(stage1).toContain("migration_runbook (v1):")
    expect(stage1).toContain("[topic/migrations]")
    expect(stage1).not.toContain("Step 45: Backfill shadow column")
    expect(stage1.split("\n").length).toBe(2)

    // Stage-2 recallTopic retrieves full multi-KB payload and decrypts transparently
    const recalled = ledger.recallTopic("migrations", { projectRoot: root })
    expect(recalled.ok).toBe(true)
    expect(recalled.entries).toHaveLength(1)
    expect(recalled.entries[0]!.content).toContain("Step 59: Backfill shadow column")

    const searched = ledger.searchRelevantMemories("Backfill shadow column batch_42", {
      projectRoot: root
    })
    expect(searched.ok).toBe(true)
    expect(searched.matches).toHaveLength(1)
    expect(searched.matches[0]!.topicRecord?.content).toContain("batch_42")

    // Forget zero-overwrites Stage-1 log AND unlinks Stage-2 topic file
    const forgotten = ledger.forget({
      scope: "project",
      projectRoot: root,
      key: "migration_runbook"
    })
    expect(forgotten.ok).toBe(true)
    expect(ledger.recallTopic("migrations", { projectRoot: root }).entries).toHaveLength(0)
    const topicsDir = path.join(root, "topics")
    const remainingFiles = fs.existsSync(topicsDir) ? fs.readdirSync(topicsDir) : []
    expect(remainingFiles).toHaveLength(0)
  })

  it("2. caps Stage-1 pointer index strictly at <= 200 lines and ranks by salience + recency", () => {
    const root = makeTempDir("arc06-agent-cap-")
    const ledger = new VerifiedMemoryLedger(path.join(root, "events.jsonl"))

    for (let i = 0; i < 230; i += 1) {
      const key = `fact_${String(i).padStart(3, "0")}`
      ledger.remember({
        scope: "session",
        sessionId: "sess-cap",
        key,
        value: `Low-salience note number ${i}`
      })
    }

    // High-salience project fact revised multiple times ranks at the top
    ledger.remember({
      scope: "project",
      projectRoot: root,
      key: "critical_invariant",
      topic: "architecture",
      value: "Preserve Turn-0 prefix stability across dynamic updates"
    })
    ledger.revise({
      scope: "project",
      projectRoot: root,
      key: "critical_invariant",
      topic: "architecture",
      reason: "update",
      value: "Preserve Turn-0 wire prefix byte-for-byte across dynamic updates"
    })
    ledger.revise({
      scope: "project",
      projectRoot: root,
      key: "critical_invariant",
      topic: "architecture",
      reason: "update",
      value: "Preserve Turn-0 wire prefix byte-for-byte and append dynamic deltas to user suffix"
    })

    const indexText = ledger.buildActiveMemorySection({
      projectRoot: root,
      sessionId: "sess-cap",
      maxBytes: 8_192
    })
    const lines = indexText.split("\n")
    expect(lines.length).toBeLessThanOrEqual(MAX_ACTIVE_MEMORY_INDEX_LINES)
    expect(lines[0]).toBe("# Active Verified Memory Facts")
    expect(lines[1]).toContain("critical_invariant (v3):")
    expect(lines[1]).toContain("[topic/architecture]")
  })

  it("3. threads encryptedCompactionItems through SpeculativeCompactionOrchestrator snapshot and cutover", async () => {
    const encryptedItems = [
      { id: "cmp_enc_1", type: "compaction", encrypted_content: "ENC_BLOB_PAYLOAD_001" }
    ]
    const orchestrator = new SpeculativeCompactionOrchestrator({
      startRatio: 0.7,
      persistRatio: 0.9,
      summarizeAsync: async () => ({
        summary: "Structured speculative summary with encrypted state",
        encryptedCompactionItems: encryptedItems
      })
    })
    const messages: Array<{ readonly role: "user" | "assistant"; readonly content: string; readonly encryptedCount?: number }> = [
      { role: "user", content: "First task ".repeat(80) },
      { role: "assistant", content: "First reply ".repeat(80) }
    ]
    const startOut = orchestrator.evaluateContextStep({
      sessionId: "ses-enc",
      messages,
      toCompactable: (ms) => ms.map((m) => ({ role: m.role, text: m.content })),
      buildCheckpointMessage: (text, _tpl, enc) => ({
        role: "user" as const,
        content: text,
        encryptedCount: enc?.length ?? 0
      }),
      estimatedPromptTokens: 800,
      contextWindowTokens: 1_000,
      cwd: "/tmp",
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: true,
      includeWorkingSet: true
    })
    expect(startOut.action).toBe("started_background")
    const snap = await orchestrator.waitForInFlight("ses-enc")
    expect(snap?.encryptedCompactionItems).toEqual(encryptedItems)

    const cutover = orchestrator.evaluateContextStep({
      sessionId: "ses-enc",
      messages: [...messages, { role: "user" as const, content: "Follow-up past persist watermark" }],
      toCompactable: (ms) => ms.map((m) => ({ role: m.role, text: m.content })),
      buildCheckpointMessage: (text, _tpl, enc) => ({
        role: "user" as const,
        content: text,
        encryptedCount: enc?.length ?? 0
      }),
      estimatedPromptTokens: 950,
      contextWindowTokens: 1_000,
      cwd: "/tmp",
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: true,
      includeWorkingSet: true
    })
    expect(cutover.action).toBe("committed_cutover")
    if (cutover.action === "committed_cutover") {
      expect(cutover.encryptedCompactionItems).toEqual(encryptedItems)
      expect((cutover.messages[0] as { encryptedCount?: number }).encryptedCount).toBe(1)
    }
  })
})
