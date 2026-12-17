import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  clearSessionGitAuthFilesEffect,
  hydrateFromCachedRepoZeroCopyEffect,
  pruneOldWorkspacesEffect,
  scanCachedReposEffect,
  shouldSyncCachedRepoEffect,
  willSeedCachedCoaxBinEffect,
  writeWorkspaceManifestEffect
} from "../sandbox/bridge-git-hydration.ts"

describe("Effect FileSystem & Path Wave 3 zero-disk suites (#14541)", () => {
  it("tests bridge-git-hydration cache scan, workspace pruning, coax bin checks, manifest writing & zero-copy alternates in memory", async () => {
    const fakeSha = "0123456789abcdef0123456789abcdef01234567"
    const mem = makeMemoryFileSystem(
      {
        "/cache/openagents/.git/HEAD": "ref: refs/heads/main\n",
        "/cache/openagents/.git/refs/heads/main": `${fakeSha}\n`,
        "/cache/openagents/.git/refs/heads/feat-warm": `${fakeSha}\n`,
        "/cache/openagents/.git/shallow": `${fakeSha}\n`,
        "/cache/openagents/coax/bin/coax": "#!/bin/sh\n",
        "/ws/sess_keep/openagents/.git/HEAD": "ref: refs/heads/main\n",
        "/ws/sess_keep/openagents/coax/README.md": "coax\n",
        "/ws/sess_old_1/file.txt": "old1",
        "/ws/sess_old_2/file.txt": "old2",
        "/tmp/oa-git-auth-sess_cleanup.json": "{}"
      },
      [
        "/cache/openagents/.git/objects",
        "/ws/sess_keep",
        "/ws/sess_old_1",
        "/ws/sess_old_2",
        "/tmp/oa-gh-sess_cleanup"
      ]
    )

    const mockExec = async (_cmd: string, args: ReadonlyArray<string>) => {
      if (args.includes("get-url")) {
        return { ok: true, code: 0, stdout: "https://github.com/OpenAgentsInc/openagents.git\n", stderr: "" }
      }
      if (args.includes("rev-parse") && args.includes("--verify")) {
        return { ok: true, code: 0, stdout: `${fakeSha}\n`, stderr: "" }
      }
      if (args.includes("--abbrev-ref")) {
        return { ok: true, code: 0, stdout: "main\n", stderr: "" }
      }
      if (args.includes("log")) {
        return { ok: true, code: 0, stdout: "0123456 feat: zero-disk test\n", stderr: "" }
      }
      return { ok: true, code: 0, stdout: "", stderr: "" }
    }

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const scanned = yield* scanCachedReposEffect({ cacheRoot: "/cache", execGit: mockExec })
        const syncMain = yield* shouldSyncCachedRepoEffect("/cache/openagents", "main")
        const syncWarm = yield* shouldSyncCachedRepoEffect("/cache/openagents", "feat-warm")
        const syncCold = yield* shouldSyncCachedRepoEffect("/cache/openagents", "feat-missing")
        const willSeed = yield* willSeedCachedCoaxBinEffect(
          "/cache/openagents",
          "/ws/sess_keep/openagents"
        )
        const hydrated = yield* hydrateFromCachedRepoZeroCopyEffect(
          "/cache/openagents",
          "/ws/sess_hydrated/openagents",
          "main",
          "https://github.com/OpenAgentsInc/openagents.git",
          {},
          undefined,
          mockExec
        )
        const manifest = yield* writeWorkspaceManifestEffect(
          "/ws/sess_keep",
          [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
          {},
          undefined,
          undefined,
          undefined,
          mockExec
        )
        const reaped: Array<string> = []
        const pruned = yield* pruneOldWorkspacesEffect("sess_keep", {
          workspaceRoot: "/ws",
          maxIdleDirs: 2,
          activeDirs: new Set<string>(["/ws/sess_hydrated"]),
          reapSession: (name) => reaped.push(name)
        })
        yield* clearSessionGitAuthFilesEffect("sess_cleanup")
        return { scanned, syncMain, syncWarm, syncCold, willSeed, hydrated, manifest, pruned, reaped }
      }).pipe(Effect.provide(mem.layer))
    )

    expect(result.scanned.get("openagentsinc/openagents")).toBe("/cache/openagents")
    expect(result.syncMain).toBe(false)
    expect(result.syncWarm).toBe(false)
    expect(result.syncCold).toBe(true)
    expect(result.willSeed).toBe(true)
    expect(result.hydrated).toBe(true)
    expect(result.manifest).toContain("OpenAgentsInc/openagents")
    expect(result.pruned.length).toBeGreaterThanOrEqual(1)
    expect(result.reaped.length).toBe(result.pruned.length)

    const snapshot = mem.snapshotFiles()
    expect(snapshot["/ws/sess_hydrated/openagents/.git/objects/info/alternates"]).toBe(
      "/cache/openagents/.git/objects\n"
    )
    expect(snapshot["/ws/sess_hydrated/openagents/.git/shallow"]).toBe(`${fakeSha}\n`)
    expect(snapshot["/ws/sess_keep/AGENTS.md"]).toContain("OpenAgentsInc/openagents")
    expect(snapshot["/tmp/oa-git-auth-sess_cleanup.json"]).toBeUndefined()
  })
})
