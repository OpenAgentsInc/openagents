/**
 * Comprehensive unit, concurrency, security, claim, and 1,000-session `< 5ms` benchmark tests
 * for `SessionCatalogService` (`packages/agent/src/psionic-engine/sqlite/`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import * as LayerNode from "@openagentsinc/shared/effect/layerNode.ts"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as SqlClient from "effect/sql/SqlClient"
import { afterEach, describe, expect, it } from "vitest"
import {
  SESSION_CATALOG_SCHEMA_VERSION,
  SessionCatalogService,
  acquireSyncSessionCatalog,
  applySessionCatalogMigrations,
  closeSyncSessionCatalog,
  isNetworkFilesystemPath,
  makeSessionCatalogNode,
  redactCatalogSecrets,
  resolveSessionCatalogDbPath,
  runSyncWithSessionCatalog,
  sessionCatalogFromClientLayer,
  sessionCatalogLayer,
  sqliteLayer
} from "../index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-session-catalog-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  closeSyncSessionCatalog()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("SessionCatalogService (WAL SQLite + contentless_delete FTS5 + durable claims)", () => {
  it("enforces 0o600 on .sqlite, -wal, and -shm sidecars, WAL pragmas, and compact FTS5 layout", async () => {
    const tmpDir = makeTempDir()
    const dbPath = resolveSessionCatalogDbPath(tmpDir)

    // Pre-restrict dbPath with 0o600 before opening raw sqliteLayer
    acquireSyncSessionCatalog(dbPath)
    closeSyncSessionCatalog(dbPath)
    const testLayer = sessionCatalogFromClientLayer(dbPath).pipe(
      Layer.provideMerge(sqliteLayer({ filename: dbPath }))
    )

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* SessionCatalogService

        yield* catalog.upsertSession({
          sessionId: "perm-s1",
          filePath: path.join(tmpDir, "perm-s1.jsonl"),
          cwd: tmpDir,
          provider: "psionic",
          model: "local/pq4a",
          startedAt: "2026-12-17T01:00:00.000Z",
          updatedAt: "2026-12-17T01:01:00.000Z",
          turns: 1,
          firstPrompt: "Check WAL mode and file permissions",
          totalTokens: 100
        })

        const journalRows = yield* sql<{ readonly journal_mode: string }>`PRAGMA journal_mode`
        const fkRows = yield* sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`
        const busyRows = yield* sql<{ readonly timeout: number }>`PRAGMA busy_timeout`
        const migRows = yield* sql<{ readonly version: number; readonly name: string }>`
          SELECT version, name FROM schema_migrations
        `

        return {
          schemaInfo: catalog.schemaInfo,
          journalMode: journalRows[0]?.journal_mode?.toLowerCase(),
          foreignKeys: Number(fkRows[0]?.foreign_keys),
          busyTimeout: Number(busyRows[0]?.timeout),
          migrations: migRows
        }
      }).pipe(Effect.provide(testLayer))
    )

    expect(result.schemaInfo).toEqual({
      schemaVersion: SESSION_CATALOG_SCHEMA_VERSION,
      ftsLayout: "compact"
    })
    expect(result.journalMode).toBe("wal")
    expect(result.foreignKeys).toBe(1)
    expect(result.busyTimeout).toBe(5000)
    expect(result.migrations).toEqual([
      { version: 1, name: "0001_session_catalog_v1" },
      { version: 2, name: "0002_daemon_session_host_v2" }
    ])

    if (process.platform !== "win32") {
      const dbMode = fs.statSync(dbPath).mode & 0o777
      expect(dbMode).toBe(0o600)
      for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
        if (fs.existsSync(sidecar)) {
          expect(fs.statSync(sidecar).mode & 0o777).toBe(0o600)
        }
      }
    }
  })

  it("scrubs secrets, API tokens, PEM keys, JWTs, and base64 blobs before indexing into FTS5", async () => {
    const rawSecretOpenAi = "sk-proj-SuperSecretTokenValue1234567890ABCD"
    const rawAws = "AKIAIOSFODNN7EXAMPLE"
    const rawGh = "ghp_abcdefghijklmnopqrstuvwxyz1234567890"
    const rawOa = "oa_sk_secretAgentRuntimeCredential987654"
    const rawJwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyIsInJvbGUiOiJhZG1pbiJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    const rawPem = [
      ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC",
      ["-----END", "PRIVATE KEY-----"].join(" ")
    ].join("\n")

    const combined = [
      `Key1=${rawSecretOpenAi}`,
      `AWS=${rawAws}`,
      `GH=${rawGh}`,
      `OA=${rawOa}`,
      `Authorization: Bearer ${rawSecretOpenAi}`,
      `JWT=${rawJwt}`,
      `OPENAI_API_KEY="my_inline_env_secret_value_999"`,
      rawPem
    ].join("\n")

    const scrubbed = redactCatalogSecrets(combined)
    expect(scrubbed).not.toContain("SuperSecretTokenValue")
    expect(scrubbed).not.toContain(rawAws)
    expect(scrubbed).not.toContain(rawGh)
    expect(scrubbed).not.toContain(rawOa)
    expect(scrubbed).not.toContain("SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c")
    expect(scrubbed).not.toContain("my_inline_env_secret_value_999")
    expect(scrubbed).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC")

    await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = yield* SessionCatalogService
        yield* catalog.upsertSession({
          sessionId: "sec-1",
          filePath: "/tmp/sec-1.jsonl",
          cwd: "/workspace/sec",
          provider: "psionic",
          model: "local/pq4a",
          startedAt: "2026-12-17T00:00:00.000Z",
          updatedAt: "2026-12-17T00:01:00.000Z",
          turns: 1,
          firstPrompt: `Rotate credential ${rawSecretOpenAi} in auth config`,
          totalTokens: 80,
          turnEntries: [
            {
              turnNumber: 1,
              entryKind: "user",
              userText: combined
            },
            {
              turnNumber: 1,
              entryKind: "assistant",
              assistantText: `Rotated auth config cleanly without exposing ${rawGh}.`
            }
          ]
        })

        // Searching for safe words succeeds; searching for scrubbed secret tokens yields 0 hits!
        const safeHit = yield* catalog.searchSessions({ query: "Rotate credential auth" })
        expect(safeHit.hits).toHaveLength(1)
        expect(safeHit.hits[0]?.session.firstPrompt).toContain("[REDACTED_SECRET]")
        expect(safeHit.hits[0]?.preview).not.toContain("SuperSecretTokenValue")

        for (const leakedNeedle of [
          "SuperSecretTokenValue1234567890ABCD",
          rawAws,
          "abcdefghijklmnopqrstuvwxyz1234567890",
          "secretAgentRuntimeCredential987654",
          "my_inline_env_secret_value_999"
        ]) {
          const res = yield* catalog.searchSessions({ query: leakedNeedle })
          expect(res.hits).toHaveLength(0)
        }
      }).pipe(Effect.provide(sessionCatalogLayer({ dbPath: ":memory:" })))
    )
  })

  it("maintains session metadata and FTS5 consistently across append, /rename, /tag, /fork, /rewind, diacritics, and punctuation", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = yield* SessionCatalogService

        yield* catalog.upsertSession({
          sessionId: "s-main",
          filePath: "/tmp/sessions/s-main.jsonl",
          cwd: "/repo/alpha",
          provider: "psionic",
          model: "local/pq4a",
          startedAt: "2026-12-17T02:00:00.000Z",
          updatedAt: "2026-12-17T02:00:00.000Z",
          sortTsMs: 1_000,
          turns: 0,
          firstPrompt: "",
          totalTokens: 0
        })

        // Turn 1 (with Vietnamese & Polish diacritics)
        yield* catalog.appendTurnEntries({
          sessionId: "s-main",
          filePath: "/tmp/sessions/s-main.jsonl",
          updatedAt: "2026-12-17T02:01:00.000Z",
          sortTsMs: 2_000,
          turnsDelta: 1,
          maxTurnNumber: 1,
          firstPromptCandidate: "Parse hóa đơn gateway in Łódź cluster",
          tokensDelta: 150,
          entries: [
            {
              turnNumber: 1,
              entryKind: "user",
              userText: "Parse hóa đơn gateway in Łódź cluster (src/gateway/invoice-parser.ts:42)"
            },
            {
              turnNumber: 1,
              entryKind: "assistant",
              assistantText: "Implemented deterministic invoice parser with Effect Schema."
            }
          ]
        })

        // Turn 2 (later rewound!)
        yield* catalog.appendTurnEntries({
          sessionId: "s-main",
          filePath: "/tmp/sessions/s-main.jsonl",
          updatedAt: "2026-12-17T02:02:00.000Z",
          sortTsMs: 3_000,
          turnsDelta: 1,
          maxTurnNumber: 2,
          tokensDelta: 210,
          entries: [
            {
              turnNumber: 2,
              entryKind: "user",
              userText: "Add experimental quantum-flux-capacitor cache"
            },
            {
              turnNumber: 2,
              entryKind: "assistant",
              assistantText: "Wired quantum-flux-capacitor module."
            }
          ]
        })

        // Diacritic-folded query ("hoa don lodz") and punctuation-heavy query both match!
        const foldedMatch = yield* catalog.searchSessions({ query: "hoa don lodz" })
        expect(foldedMatch.hits).toHaveLength(1)
        expect(foldedMatch.hits[0]?.session.sessionId).toBe("s-main")

        const punctMatch = yield* catalog.searchSessions({
          query: 'src/gateway/invoice-parser.ts:42 "invoice (AND OR NOT)'
        })
        expect(punctMatch.hits).toHaveLength(1)

        // /rename updates custom title and FTS5 meta immediately
        yield* catalog.renameSession({
          sessionId: "s-main",
          sessionName: "Billing Reconciliation Refactor",
          sortTsMs: 4_000
        })
        expect(
          (yield* catalog.searchSessions({ query: "Reconciliation" })).hits.map(
            (h) => h.session.sessionId
          )
        ).toEqual(["s-main"])

        // /tag sets normalized tags and enables #tag / tag: queries
        const normalizedTags = yield* catalog.setSessionTags({
          sessionId: "s-main",
          tags: ["#Billing", "Wave-2D", "billing"],
          sortTsMs: 5_000
        })
        expect(normalizedTags).toEqual(["billing", "wave-2d"])
        expect(yield* catalog.listSessions({ tag: "wave-2d" })).toHaveLength(1)
        expect((yield* catalog.searchSessions({ query: "#wave-2d parser" })).hits).toHaveLength(1)
        expect((yield* catalog.searchSessions({ query: "#nonexistent parser" })).hits).toHaveLength(
          0
        )

        // /fork records parent_session_id lineage
        yield* catalog.recordFork({
          sessionId: "s-fork-1",
          parentSessionId: "s-main",
          session: {
            sessionId: "s-fork-1",
            filePath: "/tmp/sessions/s-fork-1.jsonl",
            cwd: "/repo/alpha",
            provider: "psionic",
            model: "local/pq4a",
            startedAt: "2026-12-17T02:05:00.000Z",
            updatedAt: "2026-12-17T02:05:00.000Z",
            sortTsMs: 6_000,
            turns: 2,
            firstPrompt: "Parse hóa đơn gateway in Łódź cluster",
            totalTokens: 360,
            turnEntries: [
              {
                turnNumber: 2,
                entryKind: "assistant",
                assistantText: "Preserved quantum-flux-capacitor on fork branch."
              }
            ]
          }
        })

        const forkChildren = yield* catalog.listSessions({ parentSessionId: "s-main" })
        expect(forkChildren.map((s) => s.sessionId)).toEqual(["s-fork-1"])

        // /rewind --code-only preserves Turn 2 conversation FTS on s-main
        yield* catalog.rewindSession({
          sessionId: "s-main",
          targetTurn: 1,
          mode: "code-only",
          sortTsMs: 7_000
        })
        expect(
          (yield* catalog.searchSessions({ query: "quantum flux capacitor" })).hits
            .map((h) => h.session.sessionId)
            .sort()
        ).toEqual(["s-fork-1", "s-main"])

        // /rewind --both to Turn 1 deletes Turn 2 from s-main via contentless_delete=1 while keeping s-fork-1!
        yield* catalog.rewindSession({
          sessionId: "s-main",
          targetTurn: 1,
          mode: "both",
          sortTsMs: 8_000
        })
        const afterRewindHits = yield* catalog.searchSessions({ query: "quantum flux capacitor" })
        expect(afterRewindHits.hits.map((h) => h.session.sessionId)).toEqual(["s-fork-1"])

        const sMainAfter = yield* catalog.getSession("s-main")
        expect(Option.isSome(sMainAfter)).toBe(true)
        if (Option.isSome(sMainAfter)) {
          expect(sMainAfter.value.turns).toBe(1)
          expect(sMainAfter.value.sessionName).toBe("Billing Reconciliation Refactor")
        }

        // /rename clear removes custom title from FTS
        yield* catalog.renameSession({
          sessionId: "s-main",
          sessionName: null,
          sortTsMs: 9_000
        })
        expect((yield* catalog.searchSessions({ query: "Reconciliation" })).hits).toHaveLength(0)

        // Removing s-fork-1 triggers BEFORE DELETE cleanup of FTS5 rows
        expect(yield* catalog.removeSession("s-fork-1")).toBe(true)
        expect(
          (yield* catalog.searchSessions({ query: "quantum flux capacitor" })).hits
        ).toHaveLength(0)
      }).pipe(Effect.provide(sessionCatalogLayer({ dbPath: ":memory:" })))
    )
  })

  it("enforces durable session_claims mutual exclusion, heartbeats, fencing, and stale takeover", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = yield* SessionCatalogService

        const c1 = yield* catalog.acquireClaim({
          sessionId: "sess-claim-1",
          holderId: "tui-client-a",
          pid: 1001,
          nowMs: 10_000,
          staleAfterMs: 5_000
        })
        expect(c1).toEqual({
          acquired: true,
          tookOverStale: false,
          claim: {
            sessionId: "sess-claim-1",
            holderId: "tui-client-a",
            pid: 1001,
            claimedAtMs: 10_000,
            heartbeatAtMs: 10_000,
            status: "active"
          }
        })

        // Competing client is rejected while heartbeat is fresh
        const c2 = yield* catalog.acquireClaim({
          sessionId: "sess-claim-1",
          holderId: "desktop-client-b",
          pid: 2002,
          nowMs: 12_000,
          staleAfterMs: 5_000
        })
        expect(c2.acquired).toBe(false)
        if (!c2.acquired) {
          expect(c2.existing.holderId).toBe("tui-client-a")
        }

        // Non-owner cannot heartbeat or release tui-client-a's claim
        expect(
          yield* catalog.heartbeatClaim({
            sessionId: "sess-claim-1",
            holderId: "desktop-client-b",
            nowMs: 13_000
          })
        ).toBe(false)
        expect(
          yield* catalog.releaseClaim({
            sessionId: "sess-claim-1",
            holderId: "desktop-client-b"
          })
        ).toBe(false)

        // Owner heartbeats at t=14_000
        expect(
          yield* catalog.heartbeatClaim({
            sessionId: "sess-claim-1",
            holderId: "tui-client-a",
            nowMs: 14_000,
            status: "draining"
          })
        ).toBe(true)

        // Still fresh at t=18_000 (18_000 - 14_000 = 4_000 <= 5_000)
        expect(
          (yield* catalog.acquireClaim({
            sessionId: "sess-claim-1",
            holderId: "desktop-client-b",
            nowMs: 18_000,
            staleAfterMs: 5_000
          })).acquired
        ).toBe(false)

        // Stale at t=20_000 (20_000 - 14_000 = 6_000 > 5_000) -> desktop-client-b takes over!
        const takeover = yield* catalog.acquireClaim({
          sessionId: "sess-claim-1",
          holderId: "desktop-client-b",
          pid: 2002,
          nowMs: 20_000,
          staleAfterMs: 5_000
        })
        expect(takeover).toEqual({
          acquired: true,
          tookOverStale: true,
          claim: {
            sessionId: "sess-claim-1",
            holderId: "desktop-client-b",
            pid: 2002,
            claimedAtMs: 20_000,
            heartbeatAtMs: 20_000,
            status: "active"
          }
        })

        // Fenced old owner tui-client-a can no longer heartbeat or release!
        expect(
          yield* catalog.heartbeatClaim({
            sessionId: "sess-claim-1",
            holderId: "tui-client-a",
            nowMs: 21_000
          })
        ).toBe(false)
        expect(
          yield* catalog.releaseClaim({
            sessionId: "sess-claim-1",
            holderId: "tui-client-a"
          })
        ).toBe(false)

        const active = yield* catalog.listActiveClaims({ nowMs: 21_000, staleAfterMs: 5_000 })
        expect(active).toHaveLength(1)
        expect(active[0]?.holderId).toBe("desktop-client-b")

        const reaped = yield* catalog.reapStaleClaims({ nowMs: 30_000, staleAfterMs: 5_000 })
        expect(reaped).toBe(1)
        expect(Option.isNone(yield* catalog.getClaim("sess-claim-1"))).toBe(true)
      }).pipe(Effect.provide(sessionCatalogLayer({ dbPath: ":memory:" })))
    )
  })

  it("serializes concurrent WAL bootstrap/writes across multiple connections and composes with LayerNode", async () => {
    const tmpDir = makeTempDir()
    const dbPath = resolveSessionCatalogDbPath(tmpDir)

    await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const catalog = yield* SessionCatalogService
            yield* catalog.upsertSession({
              sessionId: `conc-${idx}`,
              filePath: path.join(tmpDir, `conc-${idx}.jsonl`),
              cwd: tmpDir,
              provider: "psionic",
              model: "local/pq4a",
              startedAt: "2026-12-17T03:00:00.000Z",
              updatedAt: "2026-12-17T03:00:00.000Z",
              sortTsMs: 1_000 + idx,
              turns: 1,
              firstPrompt: `Concurrent writer fiber ${idx}`,
              totalTokens: 10 * (idx + 1)
            })
          }).pipe(Effect.provide(sessionCatalogLayer({ dbPath })))
        )
      )
    )

    // Verify via LayerNode.compile(makeSessionCatalogNode({ dbPath }))
    const node = makeSessionCatalogNode({ dbPath })
    const sessions = await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = yield* SessionCatalogService
        return yield* catalog.listSessions({ cwd: tmpDir, limit: 20 })
      }).pipe(Effect.provide(LayerNode.compile(node)))
    )
    expect(sessions).toHaveLength(6)
    expect(sessions[0]?.sessionId).toBe("conc-5")
  })

  it("self-heals automatically when .session-catalog.sqlite is unlinked or corrupted on disk", () => {
    const tmpDir = makeTempDir()
    const dbPath = resolveSessionCatalogDbPath(tmpDir)

    runSyncWithSessionCatalog(dbPath, (catalog) =>
      catalog.upsertSession({
        sessionId: "heal-1",
        filePath: path.join(tmpDir, "heal-1.jsonl"),
        cwd: tmpDir,
        provider: "psionic",
        model: "local/pq4a",
        startedAt: "2026-12-17T04:00:00.000Z",
        updatedAt: "2026-12-17T04:00:00.000Z",
        turns: 1,
        firstPrompt: "Initial catalog entry",
        totalTokens: 50
      })
    )
    expect(fs.existsSync(dbPath)).toBe(true)

    // 1. Delete the SQLite file on disk while cached handle is still open -> re-creates cleanly!
    fs.rmSync(dbPath, { force: true })
    fs.rmSync(`${dbPath}-wal`, { force: true })
    fs.rmSync(`${dbPath}-shm`, { force: true })

    const afterDelete = runSyncWithSessionCatalog(dbPath, (catalog) => catalog.listSessions())
    expect(afterDelete).toEqual([])
    expect(fs.existsSync(dbPath)).toBe(true)

    // 2. Corrupt the SQLite file with invalid header bytes -> purges and rebuilds cleanly!
    closeSyncSessionCatalog(dbPath)
    fs.writeFileSync(dbPath, "NOT_A_VALID_SQLITE_HEADER_BYTES_CORRUPTED", { mode: 0o600 })

    const afterCorrupt = runSyncWithSessionCatalog(dbPath, (catalog) =>
      Effect.gen(function* () {
        yield* catalog.upsertSession({
          sessionId: "heal-2",
          filePath: path.join(tmpDir, "heal-2.jsonl"),
          cwd: tmpDir,
          provider: "psionic",
          model: "local/pq4a",
          startedAt: "2026-12-17T04:05:00.000Z",
          updatedAt: "2026-12-17T04:05:00.000Z",
          turns: 1,
          firstPrompt: "Recovered after corruption",
          totalTokens: 75
        })
        return yield* catalog.listSessions()
      })
    )
    expect(afterCorrupt.map((s) => s.sessionId)).toEqual(["heal-2"])
  })

  it("queries listSessions and FTS5 searchSessions in < 5ms across 1,000+ indexed sessions", () => {
    const tmpDir = makeTempDir("oa-bench-1k-")
    const dbPath = resolveSessionCatalogDbPath(tmpDir)

    const batch = Array.from({ length: 1_050 }, (_, i) => ({
      sessionId: `2026-12-17_00-00-00-s${String(i).padStart(4, "0")}`,
      filePath: path.join(tmpDir, `2026-12-17_00-00-00-s${String(i).padStart(4, "0")}.jsonl`),
      cwd: i % 3 === 0 ? "/workspace/alpha" : "/workspace/beta",
      provider: "psionic",
      model: "local/pq4a",
      startedAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:05:00.000Z",
      sortTsMs: 1_700_000_000_000 + i * 1_000,
      turns: (i % 5) + 1,
      firstPrompt:
        i === 777
          ? "Investigate deterministic hypergraph scheduler deadlock"
          : `Routine refactor task ${i} on module-${i % 40}`,
      tags: i % 10 === 0 ? ["release", "perf"] : ["dev"],
      totalTokens: 500 + i,
      turnEntries: [
        {
          turnNumber: 1,
          entryKind: "user" as const,
          userText:
            i === 777
              ? "Investigate deterministic hypergraph scheduler deadlock in FiberSet"
              : `Please inspect module-${i % 40} and run unit suite ${i}`
        },
        {
          turnNumber: 1,
          entryKind: "assistant" as const,
          assistantText:
            i === 777
              ? "Resolved hypergraph scheduler deadlock using Semaphore.withPermit."
              : `Completed verification for module-${i % 40}.`
        }
      ]
    }))

    runSyncWithSessionCatalog(dbPath, (catalog) => catalog.upsertBatch(batch))

    // Warm one query so prepared statement cache reflects steady-state CLI/server queries
    runSyncWithSessionCatalog(dbPath, (catalog) =>
      catalog.listSessions({ cwd: "/workspace/alpha", limit: 20 })
    )
    runSyncWithSessionCatalog(dbPath, (catalog) =>
      catalog.searchSessions({ query: "hypergraph deadlock", limit: 20 })
    )

    const listStart = performance.now()
    const listed = runSyncWithSessionCatalog(dbPath, (catalog) =>
      catalog.listSessions({ cwd: "/workspace/alpha", limit: 20 })
    )
    const listElapsedMs = performance.now() - listStart

    const searchStart = performance.now()
    const searched = runSyncWithSessionCatalog(dbPath, (catalog) =>
      catalog.searchSessions({ query: "hypergraph scheduler deadlock", limit: 20 })
    )
    const searchElapsedMs = performance.now() - searchStart

    expect(listed).toHaveLength(20)
    expect(listed[0]?.sessionId).toBe("2026-12-17_00-00-00-s1047")
    expect(searched.hits).toHaveLength(1)
    expect(searched.hits[0]?.session.sessionId).toBe("2026-12-17_00-00-00-s0777")

    expect(listElapsedMs).toBeLessThan(5)
    expect(searchElapsedMs).toBeLessThan(5)
  })

  it("falls back cleanly from WAL to DELETE on network filesystems and migrates v1 DBs to v2 daemon_* tables", async () => {
    expect(isNetworkFilesystemPath(":memory:")).toBe(false)
    expect(isNetworkFilesystemPath("//nas.internal/home/user/.session-catalog.sqlite")).toBe(true)
    expect(isNetworkFilesystemPath("\\\\nas\\share\\catalog.sqlite")).toBe(true)
    expect(
      isNetworkFilesystemPath("/mnt/nfs-home/.openagents/catalog.sqlite", {
        platform: "linux",
        procMountsText:
          "rootfs / ext4 rw 0 0\n10.0.0.5:/export /mnt/nfs-home nfs4 rw,relatime 0 0\n"
      })
    ).toBe(true)
    expect(
      isNetworkFilesystemPath("/mnt/ssh/.openagents/catalog.sqlite", {
        platform: "linux",
        procMountsText: "user@box:/ /mnt/ssh fuse.sshfs rw,nosuid 0 0\n"
      })
    ).toBe(true)
    expect(
      isNetworkFilesystemPath("/home/local/.openagents/catalog.sqlite", {
        platform: "linux",
        procMountsText: "/dev/nvme0n1p2 / ext4 rw,relatime 0 0\n"
      })
    ).toBe(false)
    expect(
      isNetworkFilesystemPath("/mnt/smb/catalog.sqlite", {
        platform: "linux",
        statfsMagic: 0xfe534d42
      })
    ).toBe(true)

    const tmpDir = makeTempDir("oa-netfs-fallback-")
    const netDbPath = path.join(tmpDir, "network-mounted.sqlite")
    const { DatabaseSync } = await import("node:sqlite")
    // Simulate an existing v1 database on a network mount before upgrading to v2 with DELETE journal mode
    const seedV1 = new DatabaseSync(netDbPath)
    seedV1.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        applied_at_ms INTEGER NOT NULL
      );
      INSERT INTO schema_migrations VALUES (1, '0001_session_catalog_v1', 1700000000000);
      CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY NOT NULL,
        file_path TEXT NOT NULL UNIQUE,
        file_name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        sort_ts_ms REAL NOT NULL,
        turns INTEGER NOT NULL DEFAULT 0,
        first_prompt TEXT NOT NULL DEFAULT '',
        session_name TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        total_tokens INTEGER NOT NULL DEFAULT 0,
        parent_session_id TEXT,
        is_subagent INTEGER NOT NULL DEFAULT 0,
        file_mtime_ms REAL NOT NULL DEFAULT 0,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        fts_indexed INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO sessions (
        session_id, file_path, file_name, cwd, provider, model, started_at, updated_at, sort_ts_ms, turns, first_prompt
      ) VALUES (
        'v1-preserved', '/ws/v1.jsonl', 'v1.jsonl', '/ws', 'psionic', 'local/pq4a',
        '2026-12-20T00:00:00.000Z', '2026-12-20T00:01:00.000Z', 1700000000000, 2, 'keep me'
      );
    `)
    seedV1.close()

    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const info = yield* applySessionCatalogMigrations(sql, netDbPath, {
          networkProbe: { mountType: "nfs4" }
        })
        const jm = yield* sql<{ readonly journal_mode: string }>`PRAGMA journal_mode`
        const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'daemon_%' ORDER BY name ASC
        `
        const preserved = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM sessions WHERE session_id = 'v1-preserved'
        `
        return {
          info,
          journalMode: jm[0]?.journal_mode?.toLowerCase(),
          daemonTables: tables.map((r) => r.name),
          preservedCount: preserved.length
        }
      }).pipe(Effect.provide(sqliteLayer({ filename: netDbPath, disableWAL: true })))
    )

    expect(out.info.schemaVersion).toBe(2)
    expect(out.journalMode).toBe("delete")
    expect(out.preservedCount).toBe(1)
    expect(out.daemonTables).toEqual([
      "daemon_command_receipts",
      "daemon_pending_approvals",
      "daemon_session_events",
      "daemon_sessions"
    ])
  })
})
