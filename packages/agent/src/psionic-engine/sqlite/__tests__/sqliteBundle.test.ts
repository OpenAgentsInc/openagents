/**
 * Verifies `#sqlite` conditional subpath resolution across Node 24 (`vitest` -> `sqlite.node.ts`)
 * and Bun (`bun build` / `bun` runtime -> `sqlite.bun.ts`), ensuring `bun:sqlite` never leaks
 * into Node/default bundles and `node:sqlite` never leaks into Bun-compiled bundles.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/test/sqlite-bundle.test.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { SessionCatalogService, sessionCatalogLayer, sqliteDriverName } from "../index.ts"

const BunLiveProbeResultSchema = Schema.fromJsonString(
  Schema.Struct({
    topDriver: Schema.String,
    svcDriver: Schema.String,
    layout: Schema.String,
    hits: Schema.Number,
    claimed: Schema.Boolean,
    found: Schema.Boolean
  })
)

const TranscriptE2eProbeSchema = Schema.fromJsonString(
  Schema.Struct({
    runtime: Schema.String,
    dbFileMode: Schema.Number,
    renamedFirstPrompt: Schema.String,
    clearedFirstPrompt: Schema.String,
    taggedHitIds: Schema.Array(Schema.String),
    forkParentId: Schema.String,
    postRewindHitIds: Schema.Array(Schema.String),
    rebuiltAfterDeleteCount: Schema.Number,
    rebuiltHitIds: Schema.Array(Schema.String),
    fallbackListCount: Schema.Number,
    fallbackSearchIds: Schema.Array(Schema.String),
    benchSessionCount: Schema.Number,
    benchListMs: Schema.Number,
    benchSearchMs: Schema.Number,
    benchFoundTarget: Schema.Boolean
  })
)

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const AGENT_PKG_DIR = path.resolve(THIS_DIR, "../../../..")
const PSIONIC_CODE_DIR = path.resolve(AGENT_PKG_DIR, "../../apps/psionic-code")

function hasBunBinary(): boolean {
  try {
    const out = execFileSync("bun", ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
      env: { ...process.env, SSH_CONNECTION: "1" }
    })
    return out.trim().length > 0
  } catch {
    return false
  }
}

function runBunBundleCheck(options: {
  readonly cwd: string
  readonly entrypoint: string
  readonly target: "bun" | "browser"
  readonly conditions: ReadonlyArray<string>
}): string {
  const script = `
    import path from "node:path";
    const externalizeBare = {
      name: "externalize-bare",
      setup(build) {
        build.onResolve({ filter: /^[^.#/]/ }, (args) => {
          if (args.path.startsWith("@openagentsinc/agent/")) return undefined;
          return { path: args.path, external: true };
        });
      },
    };
    const result = await Bun.build({
      entrypoints: [${JSON.stringify(options.entrypoint)}],
      target: ${JSON.stringify(options.target)},
      conditions: ${JSON.stringify(options.conditions)},
      plugins: [externalizeBare],
      throw: false,
    });
    if (!result.success || result.logs.length > 0) {
      console.error(result.logs);
      process.exit(1);
    }
    process.stdout.write(await result.outputs[0].text());
  `
  return execFileSync("bun", ["-e", script], {
    cwd: options.cwd,
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, SSH_CONNECTION: "1" }
  })
}

describe("#sqlite conditional subpath resolution", () => {
  it("selects sqlite.node.ts (@effect/sql-sqlite-node) under Node 24 Vitest", async () => {
    expect(sqliteDriverName).toBe("node")

    const driver = await Effect.runPromise(
      Effect.gen(function* () {
        const catalog = yield* SessionCatalogService
        return catalog.driver
      }).pipe(Effect.provide(sessionCatalogLayer({ dbPath: ":memory:" })))
    )
    expect(driver).toBe("node")
  })

  it.skipIf(!hasBunBinary() || process.platform === "win32")(
    "selects @effect/sql-sqlite-node for node/default conditions and @effect/sql-sqlite-bun for bun condition",
    () => {
      const agentEntry = path.join(AGENT_PKG_DIR, "src/psionic-engine/sqlite/index.ts")

      for (const conditions of [["node"], []] as const) {
        const nodeBundle = runBunBundleCheck({
          cwd: AGENT_PKG_DIR,
          entrypoint: agentEntry,
          target: "browser",
          conditions
        })
        expect(nodeBundle).toContain("@effect/sql-sqlite-node")
        expect(nodeBundle).not.toContain("@effect/sql-sqlite-bun")
        expect(nodeBundle).not.toContain("bun:sqlite")
      }

      const bunBundle = runBunBundleCheck({
        cwd: AGENT_PKG_DIR,
        entrypoint: agentEntry,
        target: "bun",
        conditions: ["bun"]
      })
      expect(bunBundle).toContain("@effect/sql-sqlite-bun")
      expect(bunBundle).not.toContain("@effect/sql-sqlite-node")
      expect(bunBundle).not.toContain("node:sqlite")
    }
  )

  it.skipIf(!hasBunBinary() || process.platform === "win32")(
    "resolves #sqlite from apps/psionic-code and executes live WAL + FTS5 + claims under Bun runtime",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bun-sqlite-"))
      try {
        const probeEntry = path.join(tmpDir, "probe.ts")
        fs.writeFileSync(
          probeEntry,
          `
          import * as Driver from "#sqlite";
          export const d = Driver.driverName;
          export const l = Driver.sqliteLayer;
          `,
          "utf8"
        )
        // Verify apps/psionic-code package.json #sqlite condition resolution when imported inside apps/psionic-code
        const psionicProbeScript = `
          import * as Effect from "effect/Effect";
          import * as Option from "effect/Option";
          import {
            SessionCatalogService,
            sessionCatalogLayer,
            sqliteDriverName,
          } from "@openagentsinc/agent/psionic-engine/sqlite/index.ts";

          const dbPath = ${JSON.stringify(path.join(tmpDir, "bun-live.sqlite"))};
          const out = await Effect.runPromise(
            Effect.gen(function* () {
              const catalog = yield* SessionCatalogService;
              yield* catalog.upsertSession({
                sessionId: "bun-s1",
                filePath: ${JSON.stringify(path.join(tmpDir, "bun-s1.jsonl"))},
                cwd: ${JSON.stringify(tmpDir)},
                provider: "psionic",
                model: "local/pq4a",
                startedAt: "2026-12-17T00:00:00.000Z",
                updatedAt: "2026-12-17T00:01:00.000Z",
                turns: 1,
                firstPrompt: "Verify bun sqlite FTS5 indexing",
                tags: ["bun", "fts5"],
                totalTokens: 42,
                turnEntries: [
                  {
                    turnNumber: 1,
                    entryKind: "assistant",
                    assistantText: "Compiled cleanly with zero native C++ addons.",
                  },
                ],
              });
              const search = yield* catalog.searchSessions({ query: "addons #bun" });
              const claim = yield* catalog.acquireClaim({ sessionId: "bun-s1", holderId: "bun-cli" });
              const got = yield* catalog.getSession("bun-s1");
              return {
                topDriver: sqliteDriverName,
                svcDriver: catalog.driver,
                layout: catalog.schemaInfo.ftsLayout,
                hits: search.hits.length,
                claimed: claim.acquired,
                found: Option.isSome(got),
              };
            }).pipe(Effect.provide(sessionCatalogLayer({ dbPath })))
          );
          process.stdout.write(JSON.stringify(out));
        `
        const rawJson = execFileSync("bun", ["-e", psionicProbeScript], {
          cwd: PSIONIC_CODE_DIR,
          encoding: "utf8",
          timeout: 15_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
        expect(Schema.decodeUnknownSync(BunLiveProbeResultSchema)(rawJson)).toEqual({
          topDriver: "bun",
          svcDriver: "bun",
          layout: "compact",
          hits: 1,
          claimed: true,
          found: true
        })
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(!hasBunBinary())(
    "wires transcript.ts dual-projection, /rename, /tag, /fork, /rewind, lazy backfill, .jsonl fallback, and < 5ms 1,000-session search",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-transcript-catalog-e2e-"))
      try {
        const e2eScript = `
          import fs from "node:fs";
          import path from "node:path";
          import { performance } from "node:perf_hooks";
          import {
            SESSION_CATALOG_FILENAME,
            closeSyncSessionCatalog,
          } from "@openagentsinc/agent/psionic-engine/sqlite/index.ts";
          import {
            backfillSavedSessionsCatalog,
            createSessionTranscript,
            forkSessionTranscript,
            listSavedSessions,
            parseSessionFile,
            searchSavedSessions,
          } from "./src/chat/transcript.ts";

          const rootDir = ${JSON.stringify(tmpDir)};
          const sessionsDir = path.join(rootDir, "sessions");
          const cwdA = path.join(rootDir, "repo-a");
          const cwdB = path.join(rootDir, "repo-b");
          fs.mkdirSync(cwdA, { recursive: true });
          fs.mkdirSync(cwdB, { recursive: true });

          const endpoint = {
            provider: "psionic",
            model: "local/pq4a",
            baseUrl: "http://127.0.0.1:8093/v1",
          };

          // 1. Live dual-projection across create, turns, /rename, /tag, /fork, and /rewind
          const w1 = createSessionTranscript({
            cwd: cwdA,
            endpoint,
            sessionsDir,
            sessionId: "main-sess-01",
          });
          w1.recordUserPrompt(1, "Implement WAL SQLite session catalog with sk-proj-SecretKeyValue1234567890");
          w1.recordAssistantTurn({
            turn: 1,
            text: "Wired contentless_delete FTS5 search index.",
            reasoning: "",
            rounds: 1,
            forcedSynthesis: false,
            usage: { inputTokens: 100, outputTokens: 40 },
          });
          w1.recordUserPrompt(2, "Add experimental tachyon-warp-drive module");
          w1.recordAssistantTurn({
            turn: 2,
            text: "Implemented tachyon-warp-drive prototype.",
            reasoning: "",
            rounds: 1,
            forcedSynthesis: false,
            usage: { inputTokens: 80, outputTokens: 30 },
          });

          const dbPath = path.join(sessionsDir, SESSION_CATALOG_FILENAME);
          const dbFileMode = process.platform === "win32" ? 0o600 : (fs.statSync(dbPath).mode & 0o777);

          // Secret token must NOT match in FTS5
          const leakedHits = searchSavedSessions("SecretKeyValue1234567890", { sessionsDir });
          if (leakedHits.length !== 0) {
            throw new Error("Expected 0 hits for scrubbed secret token");
          }

          // /rename + --clear roundtrip preserves underlying firstPrompt
          w1.recordSessionRename("Wave 2D SQLite Catalog");
          const renamedFirstPrompt = listSavedSessions({ sessionsDir, cwd: cwdA })[0]?.firstPrompt ?? "";
          w1.recordSessionRename(undefined);
          const clearedFirstPrompt = listSavedSessions({ sessionsDir, cwd: cwdA })[0]?.firstPrompt ?? "";

          // /tag projection + #tag search
          w1.recordSessionTags(["#Wave-2D", "SQLite"]);
          const taggedHitIds = searchSavedSessions("#wave-2d contentless_delete", { sessionsDir }).map(
            (h) => h.session.sessionId
          );

          // /fork preserves parentSessionId + history in both .jsonl and SQLite
          const loadedBeforeFork = parseSessionFile(w1.filePath);
          const forked = forkSessionTranscript({
            parentSessionId: w1.sessionId,
            cwd: cwdA,
            endpoint,
            sessionsDir,
            sessionId: "fork-sess-02",
            history: loadedBeforeFork.history,
            tags: ["forked"],
          });
          const forkSummary = listSavedSessions({
            sessionsDir,
            parentSessionId: w1.sessionId,
          })[0];
          const forkParentId = forkSummary?.parentSessionId ?? "";

          // /rewind on main-sess-01 removes Turn 2 ("tachyon-warp-drive") from FTS5 on main-sess-01, keeping fork-sess-02!
          w1.recordRewind({
            targetTurn: 1,
            targetUuid: null,
            mode: "both",
            rewoundTurns: 1,
            restoredFiles: 0,
            removedFiles: 0,
          });
          const postRewindHitIds = searchSavedSessions("tachyon warp drive", { sessionsDir }).map(
            (h) => h.session.sessionId
          );

          // 2. Delete .session-catalog.sqlite completely -> automatic self-healing backfill from canonical .jsonl!
          closeSyncSessionCatalog(dbPath);
          fs.rmSync(dbPath, { force: true });
          fs.rmSync(dbPath + "-wal", { force: true });
          fs.rmSync(dbPath + "-shm", { force: true });

          const rebuiltList = listSavedSessions({ sessionsDir, cwd: cwdA });
          const rebuiltHits = searchSavedSessions("#wave-2d contentless_delete", { sessionsDir });

          // 3. Graceful .jsonl fallback when SQLite is unavailable (replace .session-catalog.sqlite with a directory!)
          const fallbackDir = path.join(rootDir, "fallback-sessions");
          fs.mkdirSync(fallbackDir, { recursive: true });
          fs.copyFileSync(w1.filePath, path.join(fallbackDir, path.basename(w1.filePath)));
          fs.mkdirSync(path.join(fallbackDir, SESSION_CATALOG_FILENAME), { recursive: true });
          const fallbackList = listSavedSessions({ sessionsDir: fallbackDir, cwd: cwdA });
          const fallbackSearch = searchSavedSessions("contentless_delete", { sessionsDir: fallbackDir });

          // 4. 1,020-session real .jsonl directory benchmark (< 5ms listSavedSessions & searchSavedSessions!)
          const benchDir = path.join(rootDir, "bench-1020");
          fs.mkdirSync(benchDir, { recursive: true });
          for (let i = 0; i < 1020; i += 1) {
            const sid = "2026-12-17_05-00-00-b" + String(i).padStart(4, "0");
            const fp = path.join(benchDir, sid + ".jsonl");
            const sessionCwd = i % 2 === 0 ? cwdA : cwdB;
            const isTarget = i === 654;
            const jsonl = [
              JSON.stringify({
                type: "session_start",
                ts: "2026-12-17T05:00:00.000Z",
                sessionId: sid,
                cwd: sessionCwd,
                provider: "psionic",
                model: "local/pq4a",
                baseUrl: "http://127.0.0.1:8093/v1",
                tags: i % 25 === 0 ? ["milestone"] : [],
              }),
              JSON.stringify({
                type: "user_prompt",
                ts: "2026-12-17T05:00:01.000Z",
                turn: 1,
                prompt: isTarget
                  ? "Optimize eigensolver tridiagonal deflation kernel"
                  : "Routine session task number " + i,
              }),
              JSON.stringify({
                type: "assistant_turn",
                ts: "2026-12-17T05:00:02.000Z",
                turn: 1,
                text: isTarget
                  ? "Vectorized tridiagonal eigensolver deflation pass in 0.4ms."
                  : "Completed routine task " + i,
                reasoning: "",
                rounds: 1,
                forcedSynthesis: false,
                usage: { inputTokens: 60, outputTokens: 20 },
              }),
            ].join("\\n") + "\\n";
            fs.writeFileSync(fp, jsonl, { mode: 0o600 });
          }

          backfillSavedSessionsCatalog({ sessionsDir: benchDir, includeFts: true });
          // Warm prepared statements once
          listSavedSessions({ sessionsDir: benchDir, cwd: cwdA, limit: 20 });
          searchSavedSessions("eigensolver tridiagonal", { sessionsDir: benchDir, limit: 20 });

          const tList0 = performance.now();
          const benchListed = listSavedSessions({ sessionsDir: benchDir, cwd: cwdA, limit: 20 });
          const benchListMs = performance.now() - tList0;

          const tSearch0 = performance.now();
          const benchHits = searchSavedSessions("eigensolver tridiagonal deflation", {
            sessionsDir: benchDir,
            limit: 20,
          });
          const benchSearchMs = performance.now() - tSearch0;

          closeSyncSessionCatalog();

          process.stdout.write(
            JSON.stringify({
              runtime: typeof Bun !== "undefined" ? "bun" : "node",
              dbFileMode,
              renamedFirstPrompt,
              clearedFirstPrompt,
              taggedHitIds,
              forkParentId,
              postRewindHitIds,
              rebuiltAfterDeleteCount: rebuiltList.length,
              rebuiltHitIds: rebuiltHits.map((h) => h.session.sessionId),
              fallbackListCount: fallbackList.length,
              fallbackSearchIds: fallbackSearch.map((h) => h.session.sessionId),
              benchSessionCount: benchListed.length,
              benchListMs: Number(benchListMs.toFixed(3)),
              benchSearchMs: Number(benchSearchMs.toFixed(3)),
              benchFoundTarget:
                benchHits.length === 1 &&
                benchHits[0]?.session.sessionId === "2026-12-17_05-00-00-b0654",
            })
          );
        `

        const rawOut = execFileSync("bun", ["-e", e2eScript], {
          cwd: PSIONIC_CODE_DIR,
          encoding: "utf8",
          timeout: 30_000,
          env: { ...process.env, SSH_CONNECTION: "1" }
        })
        const decoded = Schema.decodeUnknownSync(TranscriptE2eProbeSchema)(rawOut)
        expect(decoded.runtime).toBe("bun")
        if (process.platform !== "win32") {
          expect(decoded.dbFileMode).toBe(0o600)
        }
        expect(decoded.renamedFirstPrompt).toBe("Wave 2D SQLite Catalog")
        expect(decoded.clearedFirstPrompt).toContain("Implement WAL SQLite session catalog")
        expect(decoded.taggedHitIds).toEqual(["main-sess-01"])
        expect(decoded.forkParentId).toBe("main-sess-01")
        expect(decoded.postRewindHitIds).toEqual(["fork-sess-02"])
        expect(decoded.rebuiltAfterDeleteCount).toBe(2)
        expect(decoded.rebuiltHitIds).toEqual(["main-sess-01"])
        expect(decoded.fallbackListCount).toBe(1)
        expect(decoded.fallbackSearchIds).toEqual(["main-sess-01"])
        expect(decoded.benchSessionCount).toBe(20)
        expect(decoded.benchFoundTarget).toBe(true)
        expect(decoded.benchListMs).toBeLessThan(5)
        expect(decoded.benchSearchMs).toBeLessThan(5)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  )
})
