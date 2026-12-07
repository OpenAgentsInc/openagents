// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Effect, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  ConversationSearchIndex,
  isSubagentOrDelegateConversation,
  searchConversations,
  writeSanitizedTranscriptMirror
} from "../src/conversationSearch.ts"
import {
  CommandOutputStream,
  DEFAULT_MAX_RETAINED_BYTES_PER_COMMAND,
  type CommandOutputFrame,
  type SettledCommandRecord
} from "../src/engine/commandOutputStream.ts"
import { resetSpillSequenceCacheForTests } from "../src/sessionArtifacts.ts"

const cleanupDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  resetSpillSequenceCacheForTests()
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave T3-N3 agent primitives (#14418)", () => {
  describe("Ephemeral CommandOutputStream (#48441)", () => {
    it("emits zero live wire frames or store commits while unexpanded, streams while expanded, caps ring buffer at 256 KiB, and settles with sequential out-0001.txt spill handles", async () => {
      const tmp = makeTempDir("oa-cmd-stream-")
      const sessionsRoot = path.join(tmp, "sessions")
      const settledCommits: Array<SettledCommandRecord> = []

      const hub = new CommandOutputStream({
        sessionsRoot,
        spillToDisk: true,
        onCommandSettled: (rec) => {
          settledCommits.push(rec)
        }
      })
      expect(hub.maxRetainedBytesPerCommand).toBe(DEFAULT_MAX_RETAINED_BYTES_PER_COMMAND)

      const target1 = { sessionId: "sess-alpha", commandId: "cmd-1" }

      // 1. Stream 80 chunks (320 KiB > 256 KiB cap) with ZERO expanded-row subscribers:
      //    -> 0 emitted wire frames and 0 durable event-store commits!
      const chunk4k = `${"x".repeat(4_080)}\n` // 4081 bytes
      for (let i = 0; i < 80; i += 1) {
        hub.append({
          ...target1,
          toolName: "Bash",
          chunk: `[line-${i}] ${chunk4k}`
        })
      }

      expect(hub.activeSubscriberCount(target1)).toBe(0)
      expect(hub.diagnostics().emittedFramesCount).toBe(0)
      expect(settledCommits).toHaveLength(0)
      expect(hub.retainedBytes(target1)).toBeLessThanOrEqual(DEFAULT_MAX_RETAINED_BYTES_PER_COMMAND)
      expect(hub.retainedBytes(target1)).toBeGreaterThan(240 * 1024)

      // 2. User expands the command row -> immediately receives bounded `replace` frame, then live `append` frames!
      const receivedFrames: Array<CommandOutputFrame> = []
      const unsubscribe = hub.subscribe(target1, (frame) => {
        receivedFrames.push(frame)
      })
      expect(hub.activeSubscriberCount(target1)).toBe(1)
      expect(receivedFrames).toHaveLength(1)
      expect(receivedFrames[0]).toMatchObject({
        kind: "replace",
        running: true,
        truncated: true
      })

      hub.append({ ...target1, chunk: "TAIL_MARKER_1\n" })
      hub.append({ ...target1, stream: "stderr", chunk: "STDERR_MARKER_2\n" })
      expect(receivedFrames).toHaveLength(3)
      expect(receivedFrames[1]).toMatchObject({
        kind: "append",
        stream: "stdout",
        text: "TAIL_MARKER_1\n",
        running: true
      })
      expect(receivedFrames[2]).toMatchObject({
        kind: "append",
        stream: "stderr",
        text: "STDERR_MARKER_2\n",
        running: true
      })

      // 3. User collapses row -> unsubscribes immediately, halting live wire frames!
      unsubscribe()
      expect(hub.activeSubscriberCount(target1)).toBe(0)
      const framesBeforeCollapsedAppend = hub.diagnostics().emittedFramesCount
      hub.append({ ...target1, chunk: "FINAL_QUIET_LINE\n" })
      expect(hub.diagnostics().emittedFramesCount).toBe(framesBeforeCollapsedAppend)

      // 4. Command finishes -> commits ONCE with <= 4 KiB head/tail preview + sequential out-0001-bash.txt handle!
      const rec1 = hub.finish({ ...target1, exitCode: 0, toolName: "Bash" })
      expect(settledCommits).toHaveLength(1)
      expect(rec1.exitCode).toBe(0)
      expect(rec1.spillHandle).toBe("out-0001-bash.txt")
      expect(rec1.spillPath).toBeTruthy()
      expect(fs.existsSync(rec1.spillPath!)).toBe(true)
      expect(Buffer.byteLength(rec1.previewHeadTail, "utf8")).toBeLessThanOrEqual(4 * 1024)
      expect(rec1.previewHeadTail).toContain("[line-0]")
      expect(rec1.previewHeadTail).toContain("FINAL_QUIET_LINE")

      // Second oversized command in same session allocates sequential `out-0002.txt` (and streams via Effect Stream)
      const target2 = { sessionId: "sess-alpha", commandId: "cmd-2" }
      const streamFiber = Effect.runPromise(
        hub.subscribeStream(target2).pipe(Stream.runCollect)
      )
      hub.append({ ...target2, chunk: "A".repeat(6_000) })
      const rec2 = hub.finish({ ...target2, exitCode: 2 })
      const collected = Array.from(await streamFiber)

      expect(rec2.spillHandle).toBe("out-0002.txt")
      expect(rec2.exitCode).toBe(2)
      expect(collected[0]?.kind).toBe("replace")
      expect(collected.at(-1)?.kind).toBe("settled")
      expect(settledCommits).toHaveLength(2)
    })
  })

  describe("Subagent & external delegate search de-flooding (#47191)", () => {
    it("excludes child subagents and external delegates by default while returning them when includeSubagents: true", () => {
      const tmp = makeTempDir("oa-search-n3-")
      const wsRoot = path.join(tmp, "repo")
      const projectsRoot = path.join(tmp, "projects")
      const dbPath = path.join(tmp, "search", "conversations.db")

      expect(isSubagentOrDelegateConversation({ id: "conv-parent-1" })).toBe(false)
      expect(isSubagentOrDelegateConversation({ id: "sub-worker-1" })).toBe(true)
      expect(isSubagentOrDelegateConversation({ id: "ext_agy_9911" })).toBe(true)
      expect(isSubagentOrDelegateConversation({ id: "ext_claude_2200" })).toBe(true)
      expect(
        isSubagentOrDelegateConversation({
          id: "conv-child-custom",
          parentConversationId: "conv-parent-1"
        })
      ).toBe(true)

      const subMirror = writeSanitizedTranscriptMirror({
        workspaceRoot: wsRoot,
        conversationId: "conv-parent-1",
        subagentId: "worker-alpha",
        projectsRoot,
        entries: [{ role: "assistant", text: "ORBITAL_TOKEN_SYNC_BEACON subagent mirror audit." }]
      })

      const idx = new ConversationSearchIndex(dbPath)
      try {
        idx.upsertBatch([
          {
            id: "conv-parent-1",
            source: "local",
            workspaceRoot: wsRoot,
            title: "Parent architecture session",
            body: "Designed ORBITAL_TOKEN_SYNC_BEACON wire compaction contract."
          },
          {
            id: "worker-mirror-row",
            source: "local",
            workspaceRoot: wsRoot,
            title: "Subagent mirror transcript",
            body: subMirror.bodyText,
            transcriptPath: subMirror.transcriptPath
          },
          {
            id: "sub-explorer-42",
            source: "local",
            workspaceRoot: wsRoot,
            title: "Explorer subagent",
            body: "Scanned ORBITAL_TOKEN_SYNC_BEACON references across 40 files."
          },
          {
            id: "ext_agy_delegate_7",
            source: "local",
            workspaceRoot: wsRoot,
            title: "Antigravity delegate",
            body: "Verified ORBITAL_TOKEN_SYNC_BEACON mutation score."
          },
          {
            id: "ext_claude_delegate_9",
            source: "cloud",
            workspaceRoot: wsRoot,
            title: "Claude delegate",
            body: "Reviewed ORBITAL_TOKEN_SYNC_BEACON edge cases."
          },
          {
            id: "conv-explicit-child",
            source: "cloud",
            workspaceRoot: wsRoot,
            title: "Linked child session",
            parentConversationId: "conv-parent-1",
            body: "Child thread discussing ORBITAL_TOKEN_SYNC_BEACON."
          }
        ])

        // Default search (`includeSubagents` omitted / false) returns ONLY the parent conversation!
        const defaultHits = idx.search({ query: "ORBITAL_TOKEN_SYNC_BEACON" })
        expect(defaultHits.count).toBe(1)
        expect(defaultHits.results.map((r) => r.conversationId)).toEqual(["conv-parent-1"])

        // Default empty-query recent list also excludes subagents & delegates!
        const defaultRecent = idx.search({ query: "" })
        expect(defaultRecent.results.map((r) => r.conversationId)).toEqual(["conv-parent-1"])

        // Explicit `includeSubagents: true` returns parent + all 5 subagent/delegate transcripts!
        const allHits = idx.search({
          query: "ORBITAL_TOKEN_SYNC_BEACON",
          includeSubagents: true,
          limit: 20
        })
        expect(allHits.count).toBe(6)
        expect(allHits.results.filter((r) => r.isSubagent).length).toBe(5)
      } finally {
        idx.close()
      }

      // Standalone `searchConversations` helper respects default & opt-in flag
      expect(searchConversations({ dbPath, query: "ORBITAL_TOKEN_SYNC_BEACON" }).count).toBe(1)
      expect(
        searchConversations({
          dbPath,
          query: "ORBITAL_TOKEN_SYNC_BEACON",
          includeSubagents: true
        }).count
      ).toBe(6)
    })

    it("migrates pre-existing conversations.db schemas seamlessly and backfills subagent flags", () => {
      const tmp = makeTempDir("oa-search-migrate-")
      const legacyDbPath = path.join(tmp, "legacy.db")

      // Create a legacy schema without `is_subagent` or `parent_conversation_id`
      const rawDb = new DatabaseSync(legacyDbPath)
      rawDb.exec(`
        CREATE TABLE conversations (
          fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          source TEXT NOT NULL CHECK (source IN ('local', 'cloud')),
          workspace_root TEXT NOT NULL,
          title TEXT NOT NULL,
          branch TEXT NOT NULL DEFAULT '',
          transcript_path TEXT NOT NULL DEFAULT '',
          updated_at INTEGER NOT NULL,
          content_fingerprint TEXT NOT NULL,
          reindex_count INTEGER NOT NULL DEFAULT 1
        );
        CREATE VIRTUAL TABLE conversation_fts USING fts5(title, body, branch);
        INSERT INTO conversations (id, source, workspace_root, title, branch, transcript_path, updated_at, content_fingerprint)
        VALUES
          ('conv-main-legacy', 'local', '/ws', 'Main Legacy', 'main', '/ws/conv.jsonl', 1000, 'fp1'),
          ('ext_agy_legacy_1', 'local', '/ws', 'Legacy AGY Delegate', 'main', '/ws/subagents/ext.jsonl', 1001, 'fp2');
        INSERT INTO conversation_fts (rowid, title, body, branch)
        VALUES
          (1, 'Main Legacy', 'QUANTUM_LEGACY_MARKER', 'main'),
          (2, 'Legacy AGY Delegate', 'QUANTUM_LEGACY_MARKER', 'main');
      `)
      rawDb.close()

      const migrated = new ConversationSearchIndex(legacyDbPath)
      try {
        expect(migrated.search({ query: "QUANTUM_LEGACY_MARKER" }).results.map((r) => r.conversationId)).toEqual([
          "conv-main-legacy"
        ])
        expect(
          migrated.search({ query: "QUANTUM_LEGACY_MARKER", includeSubagents: true }).count
        ).toBe(2)
      } finally {
        migrated.close()
      }
    })
  })
})
