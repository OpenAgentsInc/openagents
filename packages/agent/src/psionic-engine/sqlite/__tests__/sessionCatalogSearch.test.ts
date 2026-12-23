/**
 * Unit & integration tests for FTS5 snippet search (`searchSessionsWithSnippets`),
 * secret scrubbing, `{ before, match, after }` snippet spans, archive/unarchive/bulk
 * metadata operations, and idempotent schema migration (#15064).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { afterEach, describe, expect, it } from "vitest"
import {
  SessionCatalogService,
  applySessionCatalogMigrations,
  closeSyncSessionCatalog,
  resolveSessionCatalogDbPath,
  sessionCatalogFromClientLayer,
  sessionCatalogLayer,
  sqliteLayer
} from "../index.ts"
import {
  asSessionCatalogWithSearch,
  extractSnippetSpans
} from "../sessionCatalog.ts"
import * as SqlClient from "effect/sql/SqlClient"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-catalog-search-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  closeSyncSessionCatalog()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("extractSnippetSpans", () => {
  it("extracts centered { before, match, after } spans and scrubs secrets", () => {
    const raw =
      "Configured API key sk-live-1234567890abcdefghijklmnop for deploy pipeline and verified latency regression fix."
    const span = extractSnippetSpans(raw, ["latency"], 24)
    expect(span.match.toLowerCase()).toBe("latency")
    expect(span.before).toContain("verified ")
    expect(span.after).toContain(" regression")
    expect(span.before + span.match + span.after).not.toContain("sk-live-1234567890")
  })

  it("handles missing term gracefully without crashing", () => {
    const span = extractSnippetSpans("Short text with nothing matching.", ["nonexistent"], 16)
    expect(span.match).toBe("")
    expect(span.before.length).toBeGreaterThan(0)
  })
})

describe("SessionCatalogService searchSessionsWithSnippets & archive metadata (#15064)", () => {
  it("ranks FTS5 hits, returns scrubbed snippet spans, and filters archived sessions by default", async () => {
    const layer = sessionCatalogLayer({ dbPath: ":memory:" })

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const base = yield* SessionCatalogService
        const catalog = asSessionCatalogWithSearch(base)

        yield* catalog.upsertSession({
          sessionId: "sess-title-match",
          filePath: "/tmp/sessions/sess-title-match.jsonl",
          cwd: "/repo/a",
          provider: "psionic",
          model: "google/gemini-4-neon",
          startedAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:05:00Z",
          sortTsMs: 2_000,
          turns: 2,
          firstPrompt: "Fix websocket reconnect backoff",
          sessionName: "Websocket reconnect backoff",
          tags: ["mobile"],
          totalTokens: 500,
          turnEntries: [
            {
              turnNumber: 1,
              entryKind: "user",
              userText: "Please fix websocket reconnect backoff with token sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456"
            }
          ]
        })

        yield* catalog.upsertSession({
          sessionId: "sess-body-match",
          filePath: "/tmp/sessions/sess-body-match.jsonl",
          cwd: "/repo/a",
          provider: "codex",
          model: "google/gemini-4-carbon",
          startedAt: "2026-12-20T11:00:00Z",
          updatedAt: "2026-12-20T11:05:00Z",
          sortTsMs: 3_000,
          turns: 3,
          firstPrompt: "Audit inbox performance",
          sessionName: "Inbox perf",
          tags: ["perf"],
          totalTokens: 900,
          turnEntries: [
            {
              turnNumber: 2,
              entryKind: "assistant",
              assistantText:
                "Root cause was an unthrottled reconnect loop during background wakeup. Secret Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
            }
          ]
        })

        yield* catalog.upsertSession({
          sessionId: "sess-archived",
          filePath: "/tmp/sessions/sess-archived.jsonl",
          cwd: "/repo/b",
          provider: "psionic",
          model: "google/gemini-4-neon",
          startedAt: "2026-12-20T09:00:00Z",
          updatedAt: "2026-12-20T09:05:00Z",
          sortTsMs: 1_000,
          turns: 1,
          firstPrompt: "Old reconnect notes",
          sessionName: "Old reconnect notes",
          tags: [],
          totalTokens: 120,
          turnEntries: [
            {
              turnNumber: 1,
              entryKind: "user",
              userText: "Archive this reconnect thread after merge."
            }
          ]
        })

        const archivedOk = yield* catalog.setArchived("sess-archived", true)
        const missingArchived = yield* catalog.setArchived("sess-does-not-exist", true)
        const archivedFlag = yield* catalog.isArchived("sess-archived")
        const activeFlag = yield* catalog.isArchived("sess-title-match")

        const defaultSearch = yield* catalog.searchSessionsWithSnippets({
          query: "reconnect",
          limit: 10
        })

        const withArchived = yield* catalog.searchSessionsWithSnippets({
          query: "reconnect",
          limit: 10,
          includeArchived: true
        })

        const bulkCount = yield* catalog.bulkSetArchived(
          ["sess-title-match", "sess-body-match", "sess-title-match"],
          true
        )
        const allArchivedIds = yield* catalog.listArchivedIds()

        const afterBulkArchive = yield* catalog.searchSessionsWithSnippets({
          query: "reconnect",
          limit: 10,
          includeArchived: false
        })

        const unarchiveCount = yield* catalog.bulkSetArchived(
          ["sess-title-match", "sess-archived"],
          false
        )
        const remainingArchivedIds = yield* catalog.listArchivedIds()

        const legacySearch = yield* catalog.searchSessions({
          query: "reconnect",
          limit: 10
        })

        return {
          archivedOk,
          missingArchived,
          archivedFlag,
          activeFlag,
          defaultSearch,
          withArchived,
          bulkCount,
          allArchivedIds,
          afterBulkArchive,
          unarchiveCount,
          remainingArchivedIds,
          legacySearch
        }
      }).pipe(Effect.provide(layer))
    )

    expect(outcome.archivedOk).toBe(true)
    expect(outcome.missingArchived).toBe(false)
    expect(outcome.archivedFlag).toBe(true)
    expect(outcome.activeFlag).toBe(false)

    // Archived excluded by default
    expect(outcome.defaultSearch.hits.map((h) => h.sessionId)).toEqual([
      "sess-title-match",
      "sess-body-match"
    ])
    expect(outcome.defaultSearch.hits[0]?.sessionId).toBe("sess-title-match")
    expect(outcome.defaultSearch.hits[0]?.catalogId).toBe("sess-title-match")
    expect(outcome.defaultSearch.hits[0]?.harness).toBe("psionic")
    expect(outcome.defaultSearch.hits[0]?.archived).toBe(false)
    expect(outcome.defaultSearch.hits[0]?.snippet.match.toLowerCase()).toBe("reconnect")
    expect(outcome.defaultSearch.hits[1]?.turnIndex).toBe(2)

    // Secrets scrubbed from snippets & titles
    for (const hit of outcome.withArchived.hits) {
      const joined = `${hit.title} ${hit.snippet.before}${hit.snippet.match}${hit.snippet.after}`
      expect(joined).not.toContain("sk-proj-")
      expect(joined).not.toContain("eyJhbGciOi")
    }

    // includeArchived includes archived session
    expect(outcome.withArchived.hits.some((h) => h.sessionId === "sess-archived" && h.archived)).toBe(
      true
    )

    // Bulk archive deduplicates IDs and hides them from default search
    expect(outcome.bulkCount).toBe(2)
    expect(outcome.allArchivedIds).toHaveLength(3)
    expect(outcome.afterBulkArchive.hits).toHaveLength(0)

    // Bulk unarchive restores selected sessions
    expect(outcome.unarchiveCount).toBe(2)
    expect(outcome.remainingArchivedIds).toEqual(["sess-body-match"])

    // Existing searchSessions remains backwards-compatible
    expect(outcome.legacySearch.hits.length).toBeGreaterThanOrEqual(2)
  })

  it("supports tag-only snippet search respecting includeArchived", async () => {
    const layer = sessionCatalogLayer({ dbPath: ":memory:" })

    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = asSessionCatalogWithSearch(yield* SessionCatalogService)
        yield* catalog.upsertSession({
          sessionId: "tag-active",
          filePath: "/tmp/tag-active.jsonl",
          cwd: "/repo",
          provider: "psionic",
          model: "google/gemini-4-neon",
          startedAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:00:00Z",
          turns: 1,
          firstPrompt: "Active tagged session",
          tags: ["release-9"],
          totalTokens: 100
        })
        yield* catalog.upsertSession({
          sessionId: "tag-archived",
          filePath: "/tmp/tag-archived.jsonl",
          cwd: "/repo",
          provider: "psionic",
          model: "google/gemini-4-neon",
          startedAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:00:00Z",
          turns: 1,
          firstPrompt: "Archived tagged session",
          tags: ["release-9"],
          totalTokens: 100
        })
        yield* catalog.setArchived("tag-archived", true)

        const excluded = yield* catalog.searchSessionsWithSnippets({
          query: "#release-9",
          includeArchived: false
        })
        const included = yield* catalog.searchSessionsWithSnippets({
          query: "#release-9",
          includeArchived: true
        })
        return { excluded, included }
      }).pipe(Effect.provide(layer))
    )

    expect(res.excluded.hits.map((h) => h.sessionId)).toEqual(["tag-active"])
    expect(res.included.hits.map((h) => h.sessionId)).toHaveLength(2)
  })

  it("migrates legacy DBs without archived column idempotently", async () => {
    const tmpDir = makeTempDir()
    const dbPath = resolveSessionCatalogDbPath(tmpDir)

    // Simulate a legacy DB migrated before the `archived` column existed
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* applySessionCatalogMigrations(sql, dbPath)
      }).pipe(Effect.provide(sqliteLayer({ filename: dbPath })))
    )

    // Open twice through SessionCatalogService — migration must be idempotent
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const layer = sessionCatalogFromClientLayer(dbPath).pipe(
        Layer.provideMerge(sqliteLayer({ filename: dbPath }))
      )
      const archivedIds = await Effect.runPromise(
        Effect.gen(function* () {
          const catalog = asSessionCatalogWithSearch(yield* SessionCatalogService)
          if (attempt === 0) {
            yield* catalog.upsertSession({
              sessionId: "legacy-1",
              filePath: path.join(tmpDir, "legacy-1.jsonl"),
              cwd: tmpDir,
              provider: "psionic",
              model: "google/gemini-4-neon",
              startedAt: "2026-12-20T10:00:00Z",
              updatedAt: "2026-12-20T10:00:00Z",
              turns: 1,
              firstPrompt: "Legacy session",
              totalTokens: 42
            })
            yield* catalog.setArchived("legacy-1", true)
          }
          return yield* catalog.listArchivedIds()
        }).pipe(Effect.provide(layer))
      )
      expect(archivedIds).toEqual(["legacy-1"])
    }
  })
})
