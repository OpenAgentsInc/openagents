import { Effect, Path } from "effect"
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
import { ActionInvokeService, callerFromAuthPrincipal } from "../server/ActionInvokeService.ts"
import {
  loadPersonaBundleFromDirEffect,
  validateSlackAppDirectoryEffect
} from "../server/slack/SlackJitSteering.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"

describe("Effect FileSystem & Path Wave 3 zero-disk suites (#14541)", () => {
  it("loads persona bundles and validates Slack app directories with zero disk I/O", async () => {
    const mem = makeMemoryFileSystem({
      "/slack-app/app/SOUL.md": "  Be concise and truthful.  \n",
      "/slack-app/app/WORLD.md": "OpenAgents workspace\n",
      "/slack-app/app/NOTES.md": "Reference note\n",
      "/slack-app/app/skills/triage/SKILL.md": [
        "---",
        "name: triage",
        "description: Triage bugs",
        "---",
        "Run $deploy when ready."
      ].join("\n"),
      "/slack-app/app/skills/mismatched/SKILL.md": [
        "---",
        "name: wrong-name",
        "---",
        "Body"
      ].join("\n"),
      "/slack-app/app/plugins/github/plugin.yaml": "name: github-plugin\nversion: 1.0.0\n",
      "/slack-app/app/plugins/github/skills/deploy/SKILL.md": [
        "---",
        "name: deploy",
        "---",
        ""
      ].join("\n")
    })

    const { bundle, validation } = await Effect.runPromise(
      Effect.gen(function*() {
        const bundle = yield* loadPersonaBundleFromDirEffect("/slack-app/app")
        const validation = yield* validateSlackAppDirectoryEffect("/slack-app", [
          "github.org",
          "unknown.key"
        ])
        return { bundle, validation }
      }).pipe(Effect.provide(mem.layer))
    )

    expect(bundle.soulMd).toBe("Be concise and truthful.")
    expect(bundle.worldMd).toBe("OpenAgents workspace")
    expect(bundle.descriptionMd).toBe("")
    expect(bundle.referenceDocs).toEqual({ "NOTES.md": "Reference note" })

    expect(validation.valid).toBe(false)
    expect(validation.pluginCount).toBe(1)
    expect(validation.skillCount).toBe(3)
    expect(validation.errors.some((e) => e.includes('must match directory "mismatched"'))).toBe(true)
    expect(validation.warnings.some((w) => w.includes("DESCRIPTION.md"))).toBe(true)
    expect(validation.warnings.some((w) => w.includes("empty instruction body"))).toBe(true)
    expect(validation.warnings.some((w) => w.includes('Unknown configDefaults key "unknown.key"'))).toBe(
      true
    )

    const missing = await Effect.runPromise(
      validateSlackAppDirectoryEffect("/does-not-exist").pipe(Effect.provide(mem.layer))
    )
    expect(missing.valid).toBe(false)
    expect(missing.errors[0]).toContain("Target directory does not exist")
  })

  it("runs WorkspaceMachineService create/write/read/list/patch/snapshot/clone/website-read entirely in memory", async () => {
    const mem = makeMemoryFileSystem()
    const pathSvc = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* Path.Path
      }).pipe(Effect.provide(mem.layer))
    )
    const actionInvoke = ActionInvokeService.makeMemory()
    const machineSvc = WorkspaceMachineService.makeMemory({
      actionInvoke,
      storageRoot: "/virtual-machines",
      fileSystem: mem.fileSystem,
      pathService: pathSvc
    })

    const caller = callerFromAuthPrincipal(
      { accountId: "acct_mem", kind: "person", authMethod: "session_cookie", label: "mem" },
      "http://127.0.0.1"
    )
    const call = (action: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        actionInvoke.invoke({
          caller,
          request: {
            action,
            scope: "project",
            scope_id: "ws_mem",
            input
          }
        })
      )

    await call("openagents.machine.create", { slug: "dev-box" })
    await call("openagents.machine.write_bytes", {
      machine: "dev-box",
      path: "src/index.ts",
      text: "export const a = 1\nexport const b = 2\n"
    })

    const readRes = (await call("openagents.machine.read_bytes", {
      machine: "dev-box",
      path: "src/index.ts"
    })).result as { text: string; path: string }
    expect(readRes.path).toBe("src/index.ts")
    expect(readRes.text).toBe("export const a = 1\nexport const b = 2\n")

    const patchRes = (await call("openagents.machine.apply_patch", {
      machine: "dev-box",
      patch: [
        "--- a/src/index.ts",
        "+++ b/src/index.ts",
        "@@ -1,2 +1,2 @@",
        " export const a = 1",
        "-export const b = 2",
        "+export const b = 42"
      ].join("\n")
    })).result as { touched_paths: ReadonlyArray<string> }
    expect(patchRes.touched_paths).toEqual(["src/index.ts"])

    const listRes = (await call("openagents.machine.list_files", {
      machine: "dev-box"
    })).result as { count: number; files: ReadonlyArray<{ path: string }> }
    expect(listRes.count).toBe(1)
    expect(listRes.files[0]?.path).toBe("src/index.ts")

    const snapRes = (await call("openagents.machine.snapshot", {
      machine: "dev-box",
      label: "v1"
    })).result as { snapshot: { snapshot_id: string; file_count: number } }
    expect(snapRes.snapshot.file_count).toBe(1)

    await call("openagents.machine.create", {
      slug: "cloned-box",
      from_snapshot_id: snapRes.snapshot.snapshot_id
    })

    const websiteFile = await Effect.runPromise(
      machineSvc.readMachineFileForWebsiteEffect({
        scope: "project",
        scopeId: "ws_mem",
        machineSlugOrId: "cloned-box",
        relativePath: "src/index.ts"
      })
    )
    expect(websiteFile.ok).toBe(true)
    if (websiteFile.ok) {
      expect(websiteFile.bytes.toString("utf8")).toBe("export const a = 1\nexport const b = 42\n")
    }
    expect(mem.hasDir("/virtual-machines")).toBe(true)
  })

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
