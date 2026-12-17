import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_FILE_STATE_MAX_BYTES,
  DEFAULT_FILE_STATE_MAX_ENTRIES,
  FileStateCache,
  computeFileContentHash,
  normalizeFileStatePath
} from "@openagentsinc/agent/tools/fileStateCache.ts"
import type { ChatEndpoint, ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import { TurnSnapshotStore, parseRewindArgs } from "../src/chat/turnSnapshots.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const payload = `${lines.join("\n")}\n`
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeToolCallSse(
  calls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly args: Record<string, unknown> }>
): Response {
  const lines = calls.map((c, idx) =>
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: idx,
                id: c.id,
                type: "function",
                function: {
                  name: c.name,
                  arguments: JSON.stringify(c.args)
                }
              }
            ]
          }
        }
      ]
    })}`
  )
  lines.push('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}')
  lines.push("data: [DONE]")
  return createMockSseResponse(lines)
}

function makeStopSse(text: string): Response {
  return createMockSseResponse([
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`,
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]"
  ])
}

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8099/v1",
  model: "test-model"
}

describe("Issue #14755 — FileStateCache LRU, Read-Before-Edit, Staleness & Coherent /rewind", () => {
  describe("1. FileStateCache LRU eviction, symlink normalization, and clone isolation", () => {
    it("defaults to 100 entries and 25 MiB byte budget", () => {
      const cache = new FileStateCache()
      expect(cache.maxEntries).toBe(DEFAULT_FILE_STATE_MAX_ENTRIES)
      expect(cache.maxEntries).toBe(100)
      expect(cache.maxBytes).toBe(DEFAULT_FILE_STATE_MAX_BYTES)
      expect(cache.maxBytes).toBe(25 * 1024 * 1024)
    })

    it("evicts least-recently-used entries by entry count and refreshes recency on get/touch", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fsc-lru-count-"))
      try {
        const files = ["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => {
          const p = path.join(tmpDir, name)
          fs.writeFileSync(p, `content-${name}\n`, "utf8")
          return p
        })
        const cache = new FileStateCache({ maxEntries: 3, maxBytes: 1024 * 1024 })
        for (const f of files.slice(0, 3)) {
          const stat = fs.statSync(f)
          const buf = fs.readFileSync(f)
          cache.recordRead({
            path: f,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            offset: 1,
            limit: 250,
            isPartialView: false,
            contentHash: computeFileContentHash(buf),
            byteLength: buf.byteLength
          })
        }
        expect(cache.size).toBe(3)

        // Touch `a.txt` so `b.txt` becomes the least-recently-used entry.
        expect(cache.get(files[0]!)).toBeDefined()

        const dStat = fs.statSync(files[3]!)
        const dBuf = fs.readFileSync(files[3]!)
        cache.recordRead({
          path: files[3]!,
          mtimeMs: dStat.mtimeMs,
          size: dStat.size,
          offset: 1,
          limit: 250,
          isPartialView: false,
          contentHash: computeFileContentHash(dBuf),
          byteLength: dBuf.byteLength
        })

        expect(cache.size).toBe(3)
        expect(cache.has(files[0]!)).toBe(true)
        expect(cache.has(files[1]!)).toBe(false) // evicted LRU
        expect(cache.has(files[2]!)).toBe(true)
        expect(cache.has(files[3]!)).toBe(true)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("evicts least-recently-used entries when total byte budget is exceeded", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fsc-lru-bytes-"))
      try {
        const cache = new FileStateCache({ maxEntries: 10, maxBytes: 100 })
        const makeFile = (name: string, size: number): string => {
          const p = path.join(tmpDir, name)
          fs.writeFileSync(p, "x".repeat(size), "utf8")
          return p
        }
        const f1 = makeFile("f1.txt", 40)
        const f2 = makeFile("f2.txt", 40)
        const f3 = makeFile("f3.txt", 45)

        for (const f of [f1, f2, f3]) {
          const stat = fs.statSync(f)
          const buf = fs.readFileSync(f)
          cache.recordRead({
            path: f,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            offset: 1,
            limit: 250,
            isPartialView: false,
            contentHash: computeFileContentHash(buf),
            byteLength: buf.byteLength
          })
        }

        // f1 (40) + f2 (40) + f3 (45) = 125 > 100 -> f1 evicted, totalBytes = 85
        expect(cache.has(f1)).toBe(false)
        expect(cache.has(f2)).toBe(true)
        expect(cache.has(f3)).toBe(true)
        expect(cache.totalBytes).toBe(85)
        expect(cache.totalBytes).toBeLessThanOrEqual(100)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("normalizes symlinks via fs.realpathSync and falls back cleanly for non-existent paths", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fsc-symlink-"))
      try {
        const realFile = path.join(tmpDir, "real.txt")
        const linkFile = path.join(tmpDir, "alias.txt")
        fs.writeFileSync(realFile, "hello symlink\n", "utf8")
        fs.symlinkSync(realFile, linkFile)

        expect(normalizeFileStatePath(linkFile)).toBe(normalizeFileStatePath(realFile))

        const cache = new FileStateCache()
        const stat = fs.statSync(realFile)
        const buf = fs.readFileSync(realFile)
        cache.recordRead({
          path: linkFile,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          offset: 1,
          limit: 250,
          isPartialView: false,
          contentHash: computeFileContentHash(buf),
          byteLength: buf.byteLength
        })

        const viaReal = cache.peek(realFile)
        expect(viaReal).toBeDefined()
        expect(viaReal?.path).toBe(fs.realpathSync(realFile))
        expect(cache.has(linkFile)).toBe(true)

        // Non-existent path resolves cleanly through real ancestor without throwing
        const missing = path.join(tmpDir, "nested", "future.txt")
        expect(normalizeFileStatePath(missing)).toBe(
          path.join(fs.realpathSync(tmpDir), "nested", "future.txt")
        )
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("clones cleanly so forked subagent cache mutations remain isolated from parent", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fsc-clone-"))
      try {
        const f1 = path.join(tmpDir, "shared.txt")
        const f2 = path.join(tmpDir, "child-only.txt")
        fs.writeFileSync(f1, "v1\n", "utf8")
        fs.writeFileSync(f2, "child\n", "utf8")

        const parent = new FileStateCache()
        const stat1 = fs.statSync(f1)
        const buf1 = fs.readFileSync(f1)
        parent.recordRead({
          path: f1,
          mtimeMs: stat1.mtimeMs,
          size: stat1.size,
          offset: 1,
          limit: 250,
          isPartialView: false,
          contentHash: computeFileContentHash(buf1),
          byteLength: buf1.byteLength
        })

        const child = parent.clone()
        expect(child.has(f1)).toBe(true)
        expect(child.totalBytes).toBe(parent.totalBytes)

        const stat2 = fs.statSync(f2)
        const buf2 = fs.readFileSync(f2)
        child.recordRead({
          path: f2,
          mtimeMs: stat2.mtimeMs,
          size: stat2.size,
          offset: 1,
          limit: 250,
          isPartialView: false,
          contentHash: computeFileContentHash(buf2),
          byteLength: buf2.byteLength
        })
        child.delete(f1)

        expect(parent.has(f1)).toBe(true)
        expect(parent.has(f2)).toBe(false)
        expect(child.has(f1)).toBe(false)
        expect(child.has(f2)).toBe(true)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("2. Read-before-edit, external modification staleness, and unchanged re-read dedup", () => {
    it("blocks edit before read and write on existing unread file without mutating disk, while allowing write on brand-new file", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rbe-guard-"))
      try {
        const existingPath = path.join(tmpDir, "existing.txt")
        fs.writeFileSync(existingPath, "original-line\n", "utf8")

        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const readTool = tools.get("read")!
        const editTool = tools.get("edit")!
        const writeTool = tools.get("write")!
        const cache = new FileStateCache()
        const ctx = { cwd: tmpDir, sessionId: "s1", agentId: "a1", fileStateCache: cache }

        // 1. edit before read -> fails without mutating disk
        const editUnread = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "existing.txt",
              oldString: "original-line",
              newString: "mutated-line"
            }),
            ctx
          )
        )
        expect(editUnread.ok).toBe(false)
        expect(editUnread.content).toContain("File must be read before editing; call read first")
        expect(fs.readFileSync(existingPath, "utf8")).toBe("original-line\n")

        // 2. write overwriting existing unread file -> fails without mutating disk
        const writeUnread = await Effect.runPromise(
          writeTool.executeRaw(
            JSON.stringify({ filePath: "existing.txt", content: "overwritten\n" }),
            ctx
          )
        )
        expect(writeUnread.ok).toBe(false)
        expect(writeUnread.content).toContain("File must be read before editing; call read first")
        expect(fs.readFileSync(existingPath, "utf8")).toBe("original-line\n")

        // 3. write creating a brand-new file -> succeeds and populates cache
        const writeNew = await Effect.runPromise(
          writeTool.executeRaw(
            JSON.stringify({ filePath: "brand-new.txt", content: "alpha\n" }),
            ctx
          )
        )
        expect(writeNew.ok).toBe(true)
        expect(writeNew.mutated).toBe(true)
        expect(fs.readFileSync(path.join(tmpDir, "brand-new.txt"), "utf8")).toBe("alpha\n")

        // 4. consecutive edit on the newly written file succeeds seamlessly
        const editNew = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "brand-new.txt",
              oldString: "alpha",
              newString: "beta"
            }),
            ctx
          )
        )
        expect(editNew.ok).toBe(true)
        expect(fs.readFileSync(path.join(tmpDir, "brand-new.txt"), "utf8")).toBe("beta\n")

        // 5. read existing.txt then edit succeeds
        const readRes = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "existing.txt" }), ctx)
        )
        expect(readRes.ok).toBe(true)
        const editAfterRead = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "existing.txt",
              oldString: "original-line",
              newString: "updated-line"
            }),
            ctx
          )
        )
        expect(editAfterRead.ok).toBe(true)
        expect(fs.readFileSync(existingPath, "utf8")).toBe("updated-line\n")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("rejects edit/write on externally modified file without mutating disk, then succeeds after re-read and across consecutive edits", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-stale-guard-"))
      try {
        const target = path.join(tmpDir, "config.txt")
        fs.writeFileSync(target, "port=3000\nhost=localhost\n", "utf8")

        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const readTool = tools.get("read")!
        const editTool = tools.get("edit")!
        const writeTool = tools.get("write")!
        const cache = new FileStateCache()
        const ctx = { cwd: tmpDir, sessionId: "s2", agentId: "a1", fileStateCache: cache }

        // Read initial version
        const r1 = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "config.txt" }), ctx)
        )
        expect(r1.ok).toBe(true)

        // External modification on disk (same size AND bumped mtime to test both signals)
        fs.writeFileSync(target, "port=4000\nhost=localhost\n", "utf8")
        const futureTime = new Date(Date.now() + 5_000)
        fs.utimesSync(target, futureTime, futureTime)

        // edit fails with staleness error without mutating disk
        const staleEdit = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "config.txt",
              oldString: "host=localhost",
              newString: "host=127.0.0.1"
            }),
            ctx
          )
        )
        expect(staleEdit.ok).toBe(false)
        expect(staleEdit.content).toContain(
          "File modified on disk since last read; re-read before editing"
        )
        expect(fs.readFileSync(target, "utf8")).toBe("port=4000\nhost=localhost\n")

        // write overwrite also fails with staleness error without mutating disk
        const staleWrite = await Effect.runPromise(
          writeTool.executeRaw(
            JSON.stringify({ filePath: "config.txt", content: "clobbered\n" }),
            ctx
          )
        )
        expect(staleWrite.ok).toBe(false)
        expect(staleWrite.content).toContain(
          "File modified on disk since last read; re-read before editing"
        )
        expect(fs.readFileSync(target, "utf8")).toBe("port=4000\nhost=localhost\n")

        // Re-read returns full updated content (NOT unchanged stub!)
        const r2 = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "config.txt" }), ctx)
        )
        expect(r2.ok).toBe(true)
        expect(r2.content).toContain("port=4000")
        expect(r2.content).not.toContain("File unchanged since last read")

        // Edit #1 succeeds after re-read
        const e1 = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "config.txt",
              oldString: "port=4000",
              newString: "port=5000"
            }),
            ctx
          )
        )
        expect(e1.ok).toBe(true)
        expect(fs.readFileSync(target, "utf8")).toBe("port=5000\nhost=localhost\n")

        // Consecutive Edit #2 succeeds without requiring another read
        const e2 = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "config.txt",
              oldString: "host=localhost",
              newString: "host=0.0.0.0"
            }),
            ctx
          )
        )
        expect(e2.ok).toBe(true)
        expect(fs.readFileSync(target, "utf8")).toBe("port=5000\nhost=0.0.0.0\n")

        // Same-millisecond content-hash-only external modification (same mtime & same size) is ALSO caught
        const savedStat = fs.statSync(target)
        fs.writeFileSync(target, "port=9999\nhost=0.0.0.0\n", "utf8")
        fs.utimesSync(target, savedStat.atime, savedStat.mtime)

        const staleHashOnly = await Effect.runPromise(
          editTool.executeRaw(
            JSON.stringify({
              filePath: "config.txt",
              oldString: "host=0.0.0.0",
              newString: "host=1.1.1.1"
            }),
            ctx
          )
        )
        expect(staleHashOnly.ok).toBe(false)
        expect(staleHashOnly.content).toContain(
          "File modified on disk since last read; re-read before editing"
        )
        expect(fs.readFileSync(target, "utf8")).toBe("port=9999\nhost=0.0.0.0\n")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("returns compact unchanged-file stub for identical (offset, limit) re-read, refreshes LRU recency, and emits full content on different slice or disk change", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-reread-dedup-"))
      try {
        const lines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}-payload-${"z".repeat(40)}`)
        const f1 = path.join(tmpDir, "one.txt")
        const f2 = path.join(tmpDir, "two.txt")
        const f3 = path.join(tmpDir, "three.txt")
        fs.writeFileSync(f1, `${lines.join("\n")}\n`, "utf8")
        fs.writeFileSync(f2, "two-body\n", "utf8")
        fs.writeFileSync(f3, "three-body\n", "utf8")

        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const readTool = tools.get("read")!
        const cache = new FileStateCache({ maxEntries: 2 })
        const ctx = { cwd: tmpDir, sessionId: "s3", agentId: "a1", fileStateCache: cache }

        // Read f1 lines 1-5
        const firstRead = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "one.txt", offset: 1, limit: 5 }), ctx)
        )
        expect(firstRead.ok).toBe(true)
        expect(firstRead.content).toContain("line-1-payload")
        expect(cache.peek(f1)?.isPartialView).toBe(true)

        // Read f2 -> cache order is [f1 (LRU), f2 (MRU)]
        await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "two.txt" }), ctx))

        // Re-read f1 with same (offset: 1, limit: 5) -> compact stub AND refreshes f1 to MRU!
        const unchangedRead = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "one.txt", offset: 1, limit: 5 }), ctx)
        )
        expect(unchangedRead.ok).toBe(true)
        expect(unchangedRead.content).toContain("[File unchanged since last read:")
        expect(unchangedRead.content).toContain("one.txt")
        expect(unchangedRead.content.length).toBeLessThan(firstRead.content.length)

        // Reading f3 now evicts f2 (LRU), NOT f1 (which was just refreshed)!
        await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "three.txt" }), ctx))
        expect(cache.has(f1)).toBe(true)
        expect(cache.has(f2)).toBe(false)
        expect(cache.has(f3)).toBe(true)

        // Reading f1 with DIFFERENT (offset: 6, limit: 5) returns full content of slice!
        const diffSlice = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "one.txt", offset: 6, limit: 5 }), ctx)
        )
        expect(diffSlice.ok).toBe(true)
        expect(diffSlice.content).toContain("line-6-payload")
        expect(diffSlice.content).not.toContain("File unchanged since last read")

        // Modifying f1 on disk invalidates unchanged stub even for same (offset: 6, limit: 5)
        fs.writeFileSync(f1, `${lines.map((l) => l.replace("line-6", "LINE-SIX")).join("\n")}\n`, "utf8")
        const future = new Date(Date.now() + 2_000)
        fs.utimesSync(f1, future, future)

        const afterChange = await Effect.runPromise(
          readTool.executeRaw(JSON.stringify({ filePath: "one.txt", offset: 6, limit: 5 }), ctx)
        )
        expect(afterChange.ok).toBe(true)
        expect(afterChange.content).toContain("LINE-SIX-payload")
        expect(afterChange.content).not.toContain("File unchanged since last read")
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })

  describe("3. Automatic pre-edit turn snapshots & coherent /rewind (and /undo alias) in non-Git dir", () => {
    it("parses /rewind argument combinations cleanly", () => {
      expect(parseRewindArgs("")).toEqual({
        kind: "rewind",
        selector: { kind: "steps", steps: 1 },
        mode: "both",
        explicitTarget: false
      })
      expect(parseRewindArgs("2 --code-only")).toEqual({
        kind: "rewind",
        selector: { kind: "steps", steps: 2 },
        mode: "code-only",
        explicitTarget: true
      })
      expect(parseRewindArgs("--conversation-only turn-1")).toEqual({
        kind: "rewind",
        selector: { kind: "turn-id", id: "turn-1", turn: 1 },
        mode: "conversation-only",
        explicitTarget: true
      })
      expect(parseRewindArgs("turn 1 --both")).toEqual({
        kind: "rewind",
        selector: { kind: "to-turn", turn: 1 },
        mode: "both",
        explicitTarget: true
      })
      expect(parseRewindArgs("before-edit")).toEqual({
        kind: "checkpoint",
        checkpointId: "before-edit",
        mode: "both"
      })
      expect(parseRewindArgs("list")).toEqual({ kind: "list" })
    })

    it("automatically snapshots pre-edit files in a non-Git dir, deduplicates blobs by SHA-256, and /rewind + /undo restore disk, FileStateCache, history, and transcript DAG atomically", async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rewind-nongit-"))
      const workspaceDir = path.join(tmpRoot, "workspace")
      const fakeHomeDir = path.join(tmpRoot, "home")
      fs.mkdirSync(workspaceDir, { recursive: true })
      fs.mkdirSync(fakeHomeDir, { recursive: true })

      try {
        // Confirm workspaceDir is NOT a git repository
        expect(fs.existsSync(path.join(workspaceDir, ".git"))).toBe(false)

        const appPath = path.join(workspaceDir, "app.txt")
        const createdPath = path.join(workspaceDir, "created.txt")
        const dupPath = path.join(workspaceDir, "dup.txt")
        fs.writeFileSync(appPath, "version=1\n", "utf8")
        fs.writeFileSync(dupPath, "version=1\n", "utf8") // identical content for SHA-256 dedup check

        const transcript = createSessionTranscript({
          cwd: workspaceDir,
          endpoint: TEST_ENDPOINT,
          homeDir: fakeHomeDir
        })
        expect(transcript).toBeDefined()

        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          workspaceDir,
          transcript,
          {
            homeDir: fakeHomeDir,
            decisionSettings: { enabled: false }
          }
        )

        // --- Turn 1: read app.txt and dup.txt (read-only turn) ---
        let t1Step = 0
        const turn1Fetch: typeof fetch = async () => {
          t1Step += 1
          if (t1Step === 1) {
            return makeToolCallSse([
              { id: "t1_read_app", name: "read", args: { filePath: "app.txt" } },
              { id: "t1_read_dup", name: "read", args: { filePath: "dup.txt" } }
            ])
          }
          return makeStopSse("Read app.txt and dup.txt.")
        }
        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Inspect app.txt and dup.txt", { fetchImpl: turn1Fetch }))
        )
        const historyAfterTurn1 = session.getHistory().length
        expect(session.getStats().turns).toBe(1)
        expect(historyAfterTurn1).toBeGreaterThanOrEqual(4)

        // --- Turn 2: edit app.txt, edit dup.txt (same pre-edit hash!), and create created.txt ---
        let t2Step = 0
        const turn2Fetch: typeof fetch = async () => {
          t2Step += 1
          if (t2Step === 1) {
            return makeToolCallSse([
              {
                id: "t2_edit_app",
                name: "edit",
                args: { filePath: "app.txt", oldString: "version=1", newString: "version=2" }
              },
              {
                id: "t2_edit_dup",
                name: "edit",
                args: { filePath: "dup.txt", oldString: "version=1", newString: "version=2-dup" }
              },
              {
                id: "t2_write_new",
                name: "write",
                args: { filePath: "created.txt", content: "brand new file\n" }
              }
            ])
          }
          if (t2Step === 2) {
            // Second edit to app.txt within Turn 2 (version=2 -> version=3): snapshot MUST retain version=1!
            return makeToolCallSse([
              {
                id: "t2_edit_app_again",
                name: "edit",
                args: { filePath: "app.txt", oldString: "version=2", newString: "version=3" }
              }
            ])
          }
          return makeStopSse("Updated app.txt to version=3, dup.txt, and created created.txt.")
        }
        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Apply v3 edits and add created.txt", { fetchImpl: turn2Fetch }))
        )

        expect(session.getStats().turns).toBe(2)
        expect(fs.readFileSync(appPath, "utf8")).toBe("version=3\n")
        expect(fs.readFileSync(dupPath, "utf8")).toBe("version=2-dup\n")
        expect(fs.readFileSync(createdPath, "utf8")).toBe("brand new file\n")

        // Verify SHA-256 content-addressed deduplication: app.txt & dup.txt had identical "version=1\n" -> only 1 blob!
        const blobsDir = session.getTurnSnapshots().getBlobsDir()
        expect(fs.existsSync(blobsDir)).toBe(true)
        const blobFiles = fs.readdirSync(blobsDir)
        expect(blobFiles).toEqual([computeFileContentHash("version=1\n")])

        // Verify /rewind list shows both turns
        const listRes = session.handleInput("/rewind list")
        expect(listRes.kind).toBe("output")
        if (listRes.kind === "output") {
          expect(listRes.text).toContain("turn-1")
          expect(listRes.text).toContain("turn-2")
          expect(listRes.text).toContain("3 files")
        }

        // --- /rewind (default --both) reverts Turn 2 atomically ---
        const rewindAction = session.handleInput("/rewind")
        expect(rewindAction.kind).toBe("rewind")
        if (rewindAction.kind === "rewind") {
          expect(rewindAction.ok).toBe(true)
          expect(rewindAction.mode).toBe("both")
          expect(rewindAction.rewoundTurns).toBe(1)
          expect(rewindAction.targetTurn).toBe(1)
          expect(rewindAction.restoredFiles?.length).toBe(2)
          expect(rewindAction.removedFiles?.length).toBe(1)
        }

        // Disk restored: app.txt & dup.txt back to "version=1\n", created.txt deleted!
        expect(fs.readFileSync(appPath, "utf8")).toBe("version=1\n")
        expect(fs.readFileSync(dupPath, "utf8")).toBe("version=1\n")
        expect(fs.existsSync(createdPath)).toBe(false)

        // Conversation history & turns rewound back to end of Turn 1!
        expect(session.getStats().turns).toBe(1)
        expect(session.getHistory().length).toBe(historyAfterTurn1)

        // FileStateCache coherently synchronized: created.txt removed, app.txt fresh with restored mtime!
        expect(session.getFileStateCache().has(createdPath)).toBe(false)
        expect(session.getFileStateCache().checkFreshness(appPath).status).toBe("fresh")

        // Because Turn 1 already read app.txt and FileStateCache synced the restored mtime,
        // a new Turn 2 can immediately edit app.txt (to version=2-alt) AND re-read dup.txt gets unchanged stub!
        const seenToolContents: Array<string> = []
        let t2AltStep = 0
        const turn2AltFetch: typeof fetch = async (_input, init) => {
          t2AltStep += 1
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          }
          for (const m of body.messages ?? []) {
            if (m.role === "tool") seenToolContents.push(m.content)
          }
          if (t2AltStep === 1) {
            return makeToolCallSse([
              { id: "alt_read_dup", name: "read", args: { filePath: "dup.txt" } },
              {
                id: "alt_edit_app",
                name: "edit",
                args: { filePath: "app.txt", oldString: "version=1", newString: "version=2-alt" }
              }
            ])
          }
          return makeStopSse("Applied version=2-alt cleanly.")
        }
        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Try alternative v2", { fetchImpl: turn2AltFetch }))
        )
        expect(fs.readFileSync(appPath, "utf8")).toBe("version=2-alt\n")
        expect(seenToolContents.some((c) => c.includes("[File unchanged since last read:"))).toBe(true)

        // Verify /undo alias executes the exact same coherent rollback
        const undoAction = session.handleInput("/undo")
        expect(undoAction.kind).toBe("rewind")
        if (undoAction.kind === "rewind") {
          expect(undoAction.ok).toBe(true)
          expect(undoAction.rewoundTurns).toBe(1)
          expect(undoAction.targetTurn).toBe(1)
        }
        expect(fs.readFileSync(appPath, "utf8")).toBe("version=1\n")
        expect(session.getStats().turns).toBe(1)
        expect(session.getHistory().length).toBe(historyAfterTurn1)

        // Verify transcript JSONL is append-only (contains rewind markers) and parses coherently on resume
        transcript?.flushSync()
        const rawJsonl = fs.readFileSync(transcript!.filePath, "utf8")
        const rawRecords = rawJsonl
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { readonly type: string; readonly parentUuid?: string | null })
        const rewindRecords = rawRecords.filter((r) => r.type === "rewind")
        expect(rewindRecords.length).toBe(2)

        const resumed = parseSessionFile(transcript!.filePath)
        expect(resumed).toBeDefined()
        expect(resumed?.summary.turns).toBe(1)
        expect(resumed?.history.length).toBe(historyAfterTurn1)
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      }
    })

    it("supports --code-only (restores disk only, invalidates cache) and --conversation-only (rewinds history only, leaves disk untouched)", async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rewind-modes-"))
      const workspaceDir = path.join(tmpRoot, "workspace")
      const snapshotDir = path.join(tmpRoot, "snapshots")
      fs.mkdirSync(workspaceDir, { recursive: true })

      try {
        const filePath = path.join(workspaceDir, "notes.txt")
        fs.writeFileSync(filePath, "step=0\n", "utf8")

        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          workspaceDir,
          undefined,
          {
            snapshotDir,
            decisionSettings: { enabled: false }
          }
        )

        // Turn 1: read + edit step=0 -> step=1
        let t1 = 0
        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Set step to 1", {
              fetchImpl: async () => {
                t1 += 1
                if (t1 === 1) {
                  return makeToolCallSse([
                    { id: "r1", name: "read", args: { filePath: "notes.txt" } }
                  ])
                }
                if (t1 === 2) {
                  return makeToolCallSse([
                    {
                      id: "e1",
                      name: "edit",
                      args: { filePath: "notes.txt", oldString: "step=0", newString: "step=1" }
                    }
                  ])
                }
                return makeStopSse("Updated to step=1.")
              }
            })
          )
        )
        const historyAfterT1 = session.getHistory().length

        // Turn 2: edit step=1 -> step=2 and create extra.txt
        let t2 = 0
        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Set step to 2 and add extra.txt", {
              fetchImpl: async () => {
                t2 += 1
                if (t2 === 1) {
                  return makeToolCallSse([
                    {
                      id: "e2",
                      name: "edit",
                      args: { filePath: "notes.txt", oldString: "step=1", newString: "step=2" }
                    },
                    {
                      id: "w2",
                      name: "write",
                      args: { filePath: "extra.txt", content: "temp\n" }
                    }
                  ])
                }
                return makeStopSse("Updated to step=2 and created extra.txt.")
              }
            })
          )
        )
        const historyAfterT2 = session.getHistory().length
        expect(fs.readFileSync(filePath, "utf8")).toBe("step=2\n")
        expect(fs.existsSync(path.join(workspaceDir, "extra.txt"))).toBe(true)

        // 1. `/rewind --code-only` restores disk to step=1 & removes extra.txt, but keeps Turn 2 in history!
        const codeOnly = session.handleInput("/rewind --code-only")
        expect(codeOnly.kind).toBe("rewind")
        if (codeOnly.kind === "rewind") {
          expect(codeOnly.ok).toBe(true)
          expect(codeOnly.mode).toBe("code-only")
        }
        expect(fs.readFileSync(filePath, "utf8")).toBe("step=1\n")
        expect(fs.existsSync(path.join(workspaceDir, "extra.txt"))).toBe(false)
        expect(session.getHistory().length).toBe(historyAfterT2)
        expect(session.getStats().turns).toBe(2)
        // Restored file invalidated in FileStateCache since conversation still reflects post-edit state
        expect(session.getFileStateCache().has(filePath)).toBe(false)

        // 2. Now `/rewind --conversation-only` rewinds history back to Turn 1 without touching disk!
        fs.writeFileSync(filePath, "manual-edit\n", "utf8")
        const convOnly = session.handleInput("/rewind --conversation-only")
        expect(convOnly.kind).toBe("rewind")
        if (convOnly.kind === "rewind") {
          expect(convOnly.ok).toBe(true)
          expect(convOnly.mode).toBe("conversation-only")
        }
        expect(session.getHistory().length).toBe(historyAfterT1)
        expect(session.getStats().turns).toBe(1)
        // Disk left completely untouched by --conversation-only!
        expect(fs.readFileSync(filePath, "utf8")).toBe("manual-edit\n")
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
      }
    })

    it("routes explicit git checkpoint labels on /undo and /rewind to checkpoint-undo for backward compatibility", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rewind-git-compat-"))
      try {
        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false } }
        )

        expect(session.handleInput("/undo before-edit")).toEqual({
          kind: "checkpoint-undo",
          checkpointId: "before-edit",
          mode: "both"
        })
        expect(session.handleInput("/rewind before-edit")).toEqual({
          kind: "checkpoint-undo",
          checkpointId: "before-edit",
          mode: "both"
        })
        // Bare /undo with 0 recorded turns falls back to git checkpoints too
        expect(session.handleInput("/undo")).toEqual({
          kind: "checkpoint-undo",
          checkpointId: undefined,
          mode: "both"
        })
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("allows same-turn recovery when a file is modified externally between read and edit", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-same-turn-stale-"))
      try {
        const target = path.join(tmpDir, "data.txt")
        fs.writeFileSync(target, "val=old\n", "utf8")

        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          tmpDir,
          undefined,
          { decisionSettings: { enabled: false } }
        )

        let round = 0
        const toolResults: Array<string> = []
        const mockFetch: typeof fetch = async (_input, init) => {
          round += 1
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
          }
          for (const m of body.messages ?? []) {
            if (m.role === "tool") toolResults.push(m.content)
          }
          if (round === 1) {
            return makeToolCallSse([{ id: "r1", name: "read", args: { filePath: "data.txt" } }])
          }
          if (round === 2) {
            // Simulate external edit right before the model calls edit!
            fs.writeFileSync(target, "val=external\n", "utf8")
            const future = new Date(Date.now() + 3_000)
            fs.utimesSync(target, future, future)
            return makeToolCallSse([
              {
                id: "e1",
                name: "edit",
                args: { filePath: "data.txt", oldString: "val=old", newString: "val=new" }
              }
            ])
          }
          if (round === 3) {
            // Model re-reads data.txt in the SAME turn -> must NOT be blocked by intra-turn dedupe!
            return makeToolCallSse([{ id: "r2", name: "read", args: { filePath: "data.txt" } }])
          }
          if (round === 4) {
            return makeToolCallSse([
              {
                id: "e2",
                name: "edit",
                args: { filePath: "data.txt", oldString: "val=external", newString: "val=merged" }
              }
            ])
          }
          return makeStopSse("Re-read and merged cleanly.")
        }

        const events = Array.from(
          await Effect.runPromise(
            Stream.runCollect(session.streamTurn("Update data.txt safely", { fetchImpl: mockFetch }))
          )
        ) as Array<ChatTurnEvent>

        expect(fs.readFileSync(target, "utf8")).toBe("val=merged\n")
        expect(
          toolResults.some((c) =>
            c.includes("File modified on disk since last read; re-read before editing")
          )
        ).toBe(true)
        expect(toolResults.some((c) => c.includes("val=external"))).toBe(true)
        expect(events.some((e) => e._tag === "Done")).toBe(true)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })

    it("TurnSnapshotStore keeps snapshots bounded by maxTurns and prunes orphaned blobs", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-snap-bounded-"))
      try {
        const snapDir = path.join(tmpDir, "snaps")
        const filePath = path.join(tmpDir, "counter.txt")
        const store = new TurnSnapshotStore({
          sessionId: "bounded-test",
          snapshotDir: snapDir,
          maxTurns: 2
        })

        for (let t = 1; t <= 3; t += 1) {
          fs.writeFileSync(filePath, `value-${t}\n`, "utf8")
          store.beginTurn({
            turn: t,
            historyLengthBefore: (t - 1) * 2,
            turnsBefore: t - 1,
            transcriptHeadUuid: null,
            promptPreview: `turn ${t}`
          })
          const pending = store.preparePreEditSnapshot(t, filePath)
          expect(pending).toBeDefined()
          store.commitPreEditSnapshot(t, pending!)
          store.finishTurn(t)
        }

        expect(store.count()).toBe(2)
        expect(store.listTurns().map((s) => s.turn)).toEqual([2, 3])
        // Turn 1's unique blob ("value-1\n") should be pruned while Turn 2 & 3 blobs remain
        const blobs = new Set(fs.readdirSync(store.getBlobsDir()))
        expect(blobs.has(computeFileContentHash("value-1\n"))).toBe(false)
        expect(blobs.has(computeFileContentHash("value-2\n"))).toBe(true)
        expect(blobs.has(computeFileContentHash("value-3\n"))).toBe(true)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  })
})
