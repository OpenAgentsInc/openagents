import { execFileSync } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import {
  buildDesktopWorktreePath,
  checkWorktreeContainment,
  DEFAULT_WORKTREE_BASE_REF,
  DESKTOP_WORKTREE_CAPABILITY,
  DESKTOP_WORKTREE_COMMAND_PREFIX,
  encodeDesktopWorktreeCommand,
  getDefaultWorktreeRoot,
  isDisjointFromMainCheckouts,
  isValidWorktreeBranchName,
  isValidWorktreeRepoSlug,
  isValidWorktreeThreadId,
  parseDesktopWorktreeCommand,
  parseWorktreeRepoSlug
} from "@openagentsinc/shared/node/desktop-worktree.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"

const require = createRequire(import.meta.url)

const gitSync = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenAgents Test",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Test",
      GIT_COMMITTER_EMAIL: "test@openagents.com",
      GIT_TERMINAL_PROMPT: "0"
    }
  }).trim()

describe("WP-B: Isolated Per-Thread Git Worktrees on Connected Desktop Hosts", () => {
  it("validates threadId, branchName, repoSlug, path containment, and __oa_worktree__ codec strictly", async () => {
    // 1. threadId validation
    assert.isTrue(isValidWorktreeThreadId("fbd7e6d0-21bf-4474-a527-d54ba4740f94"))
    assert.isTrue(isValidWorktreeThreadId("thr_1234"))
    assert.isTrue(isValidWorktreeThreadId("abcd"))
    assert.isTrue(isValidWorktreeThreadId("a".repeat(64)))

    for (const badThread of [
      "",
      "abc",
      "a".repeat(65),
      "-leading-dash",
      "../escape",
      "foo/bar",
      "foo\\bar",
      "foo..bar",
      "thread with space",
      "thread;rm -rf /",
      " thread-1",
      "thread-1 ",
      null,
      123
    ]) {
      assert.isFalse(isValidWorktreeThreadId(badThread), `expected invalid threadId: ${String(badThread)}`)
    }

    // 2. branchName validation
    assert.isTrue(isValidWorktreeBranchName("main"))
    assert.isTrue(isValidWorktreeBranchName("oa/psionic-14155"))
    assert.isTrue(isValidWorktreeBranchName("feat/wp-b-desktop-worktrees"))
    assert.isTrue(isValidWorktreeBranchName("release/v1.2.3"))
    assert.isTrue(isValidWorktreeBranchName("origin/main"))

    for (const badBranch of [
      "",
      "-flag",
      "--upload-pack=evil",
      "HEAD",
      "foo..bar",
      "foo//bar",
      "foo@{0}",
      "foo/",
      "/foo",
      ".hidden",
      "foo/.hidden",
      "foo/-dash",
      "foo.lock",
      "foo.lock/bar",
      "foo.",
      "branch with space",
      "oa/test;id",
      "oa/$(whoami)",
      "oa/`id`",
      "oa/test|cat",
      "oa/test&bg",
      "oa/test\\slash"
    ]) {
      assert.isFalse(isValidWorktreeBranchName(badBranch), `expected invalid branch: ${badBranch}`)
    }

    // 3. repoSlug validation (including dotted repo names like openagents.com)
    assert.isTrue(isValidWorktreeRepoSlug("OpenAgentsInc/openagents"))
    assert.isTrue(isValidWorktreeRepoSlug("OpenAgentsInc/openagents.com"))
    const parsedDot = parseWorktreeRepoSlug("OpenAgentsInc/openagents.com")
    assert.isTrue(parsedDot.ok)
    if (parsedDot.ok) {
      assert.strictEqual(parsedDot.slug, "openagentsinc/openagents.com")
      assert.strictEqual(parsedDot.repoDir, "openagents.com")
    }

    for (const badRepo of [
      "",
      "openagents",
      "OpenAgentsInc/openagents/extra",
      "../openagents",
      "OpenAgentsInc/..",
      "OpenAgentsInc/openagents.git",
      "OpenAgentsInc/openagents.",
      "OpenAgentsInc/-repo",
      "OpenAgentsInc/repo;id",
      "OpenAgentsInc\\openagents",
      " OpenAgentsInc/openagents"
    ]) {
      assert.isFalse(isValidWorktreeRepoSlug(badRepo), `expected invalid repoSlug: ${badRepo}`)
    }

    // 4. Default root & deterministic worktree path builder
    assert.strictEqual(
      getDefaultWorktreeRoot("/Users/demo"),
      path.join("/Users/demo", ".openagents", "worktrees")
    )

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-wt-unit-"))
    const wtRoot = path.join(tmpRoot, "worktrees")
    const mainCheckout = path.join(tmpRoot, "workspace", "openagents")
    const outsideDir = path.join(tmpRoot, "outside")
    await fsp.mkdir(wtRoot, { recursive: true })
    await fsp.mkdir(mainCheckout, { recursive: true })
    await fsp.mkdir(outsideDir, { recursive: true })

    try {
      const built = buildDesktopWorktreePath({
        threadId: "thr_alpha_1",
        repoSlug: "OpenAgentsInc/openagents",
        worktreeRoot: wtRoot
      })
      assert.isTrue(built.ok)
      if (built.ok) {
        const realWtRoot = await fsp.realpath(wtRoot)
        assert.strictEqual(built.worktreeRoot, realWtRoot)
        assert.strictEqual(built.threadDir, path.join(realWtRoot, "thr_alpha_1"))
        assert.strictEqual(built.worktreePath, path.join(realWtRoot, "thr_alpha_1", "openagents"))
        assert.strictEqual(built.repoDir, "openagents")
        assert.strictEqual(built.normalizedRepo, "openagentsinc/openagents")
        assert.isTrue(isDisjointFromMainCheckouts(built.worktreePath, [mainCheckout]))
      }

      // Main checkout overlap is rejected
      assert.isFalse(isDisjointFromMainCheckouts(mainCheckout, [mainCheckout]))
      assert.isFalse(isDisjointFromMainCheckouts(path.join(mainCheckout, "sub"), [mainCheckout]))
      assert.isFalse(isDisjointFromMainCheckouts(path.dirname(mainCheckout), [mainCheckout]))

      // Containment blocks root itself, .. traversal, and symlink escape
      assert.isFalse(checkWorktreeContainment(wtRoot, wtRoot).ok)
      assert.isFalse(checkWorktreeContainment(path.join(wtRoot, "..", "outside"), wtRoot).ok)
      const escapeLink = path.join(wtRoot, "escape-link")
      await fsp.symlink(outsideDir, escapeLink)
      assert.isFalse(checkWorktreeContainment(escapeLink, wtRoot, { requireExisting: true }).ok)
      assert.isFalse(checkWorktreeContainment(path.join(escapeLink, "sub"), wtRoot).ok)

      // 5. Encoder & parser round-trip
      const ensureCmd = encodeDesktopWorktreeCommand({
        action: "ensure",
        repo: "OpenAgentsInc/openagents",
        branch: "oa/psionic-14155",
        threadId: "thr_1234",
        baseRef: DEFAULT_WORKTREE_BASE_REF
      })
      assert.isTrue(ensureCmd.startsWith(DESKTOP_WORKTREE_COMMAND_PREFIX))
      const parsedEnsure = parseDesktopWorktreeCommand(ensureCmd)
      assert.isTrue(parsedEnsure.ok)
      if (parsedEnsure.ok && parsedEnsure.request.action === "ensure") {
        assert.strictEqual(parsedEnsure.request.repo, "openagentsinc/openagents")
        assert.strictEqual(parsedEnsure.request.branch, "oa/psionic-14155")
        assert.strictEqual(parsedEnsure.request.threadId, "thr_1234")
        assert.strictEqual(parsedEnsure.request.baseRef, "main")
      }

      const parsedList = parseDesktopWorktreeCommand(encodeDesktopWorktreeCommand({ action: "list" }))
      assert.isTrue(parsedList.ok)

      const parsedStatus = parseDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "status", threadId: "thr_1234", repo: "OpenAgentsInc/openagents.com" })
      )
      assert.isTrue(parsedStatus.ok)
      if (parsedStatus.ok && parsedStatus.request.action === "status") {
        assert.strictEqual(parsedStatus.request.repo, "openagentsinc/openagents.com")
      }

      const parsedRemove = parseDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "remove", threadId: "thr_1234" })
      )
      assert.isTrue(parsedRemove.ok)

      // Rejects malformed / injection commands
      assert.isFalse(parseDesktopWorktreeCommand("echo hi").ok)
      assert.isFalse(parseDesktopWorktreeCommand(`${DESKTOP_WORKTREE_COMMAND_PREFIX}{bad json`).ok)
      const badBranchCmd = parseDesktopWorktreeCommand(
        `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify({
          action: "ensure",
          repo: "OpenAgentsInc/openagents",
          branch: "--force;rm -rf /",
          threadId: "thr_1234"
        })}`
      )
      assert.isFalse(badBranchCmd.ok)
      if (!badBranchCmd.ok) assert.strictEqual(badBranchCmd.code, "invalid_branch")

      const badThreadCmd = parseDesktopWorktreeCommand(
        `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify({
          action: "remove",
          threadId: "../../etc"
        })}`
      )
      assert.isFalse(badThreadCmd.ok)
      if (!badThreadCmd.ok) assert.strictEqual(badThreadCmd.code, "invalid_thread_id")
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("executes real git E2E lifecycle (ensure -> isolated edits -> reuse -> status -> list -> remove) without touching main checkout", async () => {
    // Verify scripts/desktop-host-bridge.mjs is a thin shim forwarding to public/desktop-host-bridge.mjs
    const bridgeShim = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
    assert.isTrue(bridgeShim.includes("../public/desktop-host-bridge.mjs"))
    assert.isAtMost(bridgeShim.split("\n").length, 50)
    const oaDesktopShim = fs.readFileSync(path.resolve("src/sandbox/oa-desktop.cjs"), "utf8")
    assert.isTrue(oaDesktopShim.includes("../../public/oa-desktop.cjs"))
    assert.isAtMost(oaDesktopShim.split("\n").length, 50)

    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../public/desktop-host-bridge.mjs")

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-wt-e2e-"))
    const bareRemote = path.join(tmpRoot, "remote-openagents.git")
    const wsRoot = path.join(tmpRoot, "workspace")
    const mainRepo = path.join(wsRoot, "openagents")
    const wtRoot = path.join(tmpRoot, "managed-worktrees")
    const outsideDir = path.join(tmpRoot, "outside-secret")

    await fsp.mkdir(wsRoot, { recursive: true })
    await fsp.mkdir(mainRepo, { recursive: true })
    await fsp.mkdir(outsideDir, { recursive: true })

    try {
      // 1. Seed a real bare origin repo + real local checkout on branch `main`
      await fsp.mkdir(bareRemote, { recursive: true })
      gitSync(bareRemote, ["init", "--bare", "-b", "main"])

      gitSync(mainRepo, ["init", "-b", "main"])
      await fsp.writeFile(path.join(mainRepo, ".gitignore"), "coax/bin/\n", "utf8")
      await fsp.writeFile(path.join(mainRepo, "README.md"), "# OpenAgents Test Repo\n", "utf8")
      gitSync(mainRepo, ["add", ".gitignore", "README.md"])
      gitSync(mainRepo, ["commit", "-m", "initial commit"])
      gitSync(mainRepo, ["remote", "add", "origin", bareRemote])
      gitSync(mainRepo, ["push", "-u", "origin", "main"])
      // Also test matching via GitHub-style slug by pointing a second remote or testing basename fallback,
      // AND verify real fetch works when origin is reachable!
      // Put a simulated coax/bin/coax executable in the main checkout (gitignored, not in git tree)
      await fsp.mkdir(path.join(mainRepo, "coax", "bin"), { recursive: true })
      const baseCoaxBin = path.join(mainRepo, "coax", "bin", "coax")
      await fsp.writeFile(baseCoaxBin, "#!/bin/sh\necho coax-ok\n", { mode: 0o755 })

      // Leave an uncommitted local edit in the main checkout to prove worktree ops NEVER touch it!
      const mainDirtyFile = path.join(mainRepo, "MAIN_UNCOMMITTED.txt")
      await fsp.writeFile(mainDirtyFile, "do not clobber chris main checkout\n", "utf8")
      const mainHeadBefore = gitSync(mainRepo, ["rev-parse", "HEAD"])
      const mainBranchBefore = gitSync(mainRepo, ["rev-parse", "--abbrev-ref", "HEAD"])

      const realWsRoot = await fsp.realpath(wsRoot)
      const admitted = new Set<string>()
      const wtOpts = { worktreeRoot: wtRoot }

      // Verify capability advertisement includes worktree_iso
      const caps = bridgeMod.createHostTelemetryCollector([realWsRoot], 4)(0) as Array<string>
      assert.include(caps, DESKTOP_WORKTREE_CAPABILITY)

      // 2. ENSURE: creates isolated worktree, links coax/bin, admits path dynamically
      const ensureCmd = encodeDesktopWorktreeCommand({
        action: "ensure",
        repo: "OpenAgentsInc/openagents",
        branch: "oa/psionic-14155",
        threadId: "thr_e2e_1",
        baseRef: "main"
      })
      const ensureOutcome = await bridgeMod.executeDesktopWorktreeCommand(ensureCmd, {
        realRoots: [realWsRoot],
        worktreeOpts: wtOpts,
        onAdmitWorktree: (p: string) => admitted.add(p),
        onRevokeWorktree: (p: string) => admitted.delete(p)
      })
      assert.isNotNull(ensureOutcome)
      assert.strictEqual(ensureOutcome.exitCode, 0)
      const ensureRes = JSON.parse(ensureOutcome.stdout) as {
        ok: boolean
        action: string
        threadId: string
        repo: string
        repoDir: string
        worktreePath: string
        branch: string
        head: string
        created: boolean
        reused: boolean
        fetched: boolean
        coaxBinLinked: boolean
      }
      assert.isTrue(ensureRes.ok)
      assert.strictEqual(ensureRes.action, "ensure")
      assert.strictEqual(ensureRes.threadId, "thr_e2e_1")
      assert.strictEqual(ensureRes.repo, "openagentsinc/openagents")
      assert.strictEqual(ensureRes.branch, "oa/psionic-14155")
      assert.strictEqual(ensureRes.head, mainHeadBefore)
      assert.isTrue(ensureRes.created)
      assert.isFalse(ensureRes.reused)
      assert.isTrue(ensureRes.fetched)
      assert.isTrue(ensureRes.coaxBinLinked)
      assert.isTrue(admitted.has(ensureRes.worktreePath))

      // coax/bin/coax works immediately in the worktree without rebuilding!
      const wtCoaxBin = path.join(ensureRes.worktreePath, "coax", "bin", "coax")
      assert.isTrue(fs.existsSync(wtCoaxBin))
      const coaxOut = execFileSync(wtCoaxBin, [], { encoding: "utf8" }).trim()
      assert.strictEqual(coaxOut, "coax-ok")

      // Dynamic admission allows exec inside worktree, while still refusing bare worktreeRoot & outsideDir
      const effectiveRoots = [realWsRoot, ...admitted]
      assert.isTrue(bridgeMod.isRealPathAllowed(ensureRes.worktreePath, effectiveRoots).ok)
      assert.isFalse(bridgeMod.isRealPathAllowed(wtRoot, effectiveRoots).ok)
      assert.isFalse(bridgeMod.isRealPathAllowed(outsideDir, effectiveRoots).ok)

      // Make isolated changes inside the worktree and verify main checkout is 100% untouched
      await fsp.writeFile(path.join(ensureRes.worktreePath, "WORKTREE_ONLY.txt"), "isolated diff\n", "utf8")
      assert.isFalse(fs.existsSync(path.join(mainRepo, "WORKTREE_ONLY.txt")))
      assert.strictEqual(await fsp.readFile(mainDirtyFile, "utf8"), "do not clobber chris main checkout\n")
      assert.strictEqual(gitSync(mainRepo, ["rev-parse", "--abbrev-ref", "HEAD"]), mainBranchBefore)
      assert.strictEqual(gitSync(mainRepo, ["rev-parse", "HEAD"]), mainHeadBefore)

      // 3. ENSURE idempotency: second call reuses worktree and preserves uncommitted changes
      const ensureAgainOutcome = await bridgeMod.executeDesktopWorktreeCommand(ensureCmd, {
        realRoots: [realWsRoot],
        worktreeOpts: wtOpts,
        onAdmitWorktree: (p: string) => admitted.add(p)
      })
      const ensureAgain = JSON.parse(ensureAgainOutcome.stdout) as {
        ok: boolean
        created: boolean
        reused: boolean
        worktreePath: string
      }
      assert.isTrue(ensureAgain.ok)
      assert.isFalse(ensureAgain.created)
      assert.isTrue(ensureAgain.reused)
      assert.strictEqual(ensureAgain.worktreePath, ensureRes.worktreePath)
      assert.isTrue(fs.existsSync(path.join(ensureRes.worktreePath, "WORKTREE_ONLY.txt")))

      // 4. STATUS: reports branch, head, dirty=true, and short status lines (with and without --repo)
      const statusOutcome = await bridgeMod.executeDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "status", threadId: "thr_e2e_1" }),
        { realRoots: [realWsRoot], worktreeOpts: wtOpts }
      )
      assert.strictEqual(statusOutcome.exitCode, 0)
      const statusRes = JSON.parse(statusOutcome.stdout) as {
        ok: boolean
        branch: string
        head: string
        dirty: boolean
        status: string
        worktreePath: string
      }
      assert.isTrue(statusRes.ok)
      assert.strictEqual(statusRes.branch, "oa/psionic-14155")
      assert.strictEqual(statusRes.head, mainHeadBefore)
      assert.isTrue(statusRes.dirty)
      assert.include(statusRes.status, "WORKTREE_ONLY.txt")

      // 5. LIST: returns active managed worktree
      const listOutcome = await bridgeMod.executeDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "list" }),
        { realRoots: [realWsRoot], worktreeOpts: wtOpts }
      )
      assert.strictEqual(listOutcome.exitCode, 0)
      const listRes = JSON.parse(listOutcome.stdout) as {
        ok: boolean
        worktrees: Array<{ threadId: string; branch: string; dirty: boolean; worktreePath: string }>
      }
      assert.isTrue(listRes.ok)
      assert.strictEqual(listRes.worktrees.length, 1)
      assert.strictEqual(listRes.worktrees[0]!.threadId, "thr_e2e_1")
      assert.strictEqual(listRes.worktrees[0]!.branch, "oa/psionic-14155")
      assert.isTrue(listRes.worktrees[0]!.dirty)

      // 6. Symlink escape defense: status & remove refuse symlink pointing outside worktreeRoot without touching target
      await fsp.writeFile(path.join(outsideDir, "precious.txt"), "keep me\n", "utf8")
      await fsp.mkdir(path.join(wtRoot, "thr_evil"), { recursive: true })
      await fsp.symlink(outsideDir, path.join(wtRoot, "thr_evil", "openagents"))
      const evilRemove = await bridgeMod.executeDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "remove", threadId: "thr_evil", repo: "OpenAgentsInc/openagents" }),
        { realRoots: [realWsRoot], worktreeOpts: wtOpts }
      )
      assert.strictEqual(evilRemove.exitCode, 1)
      const evilRemoveBody = JSON.parse(evilRemove.stdout) as { ok: boolean; code: string }
      assert.isFalse(evilRemoveBody.ok)
      assert.strictEqual(evilRemoveBody.code, "outside_worktree_root")
      assert.isTrue(fs.existsSync(path.join(outsideDir, "precious.txt")))
      await fsp.rm(path.join(wtRoot, "thr_evil"), { recursive: true, force: true })

      // 7. REMOVE: cleanly removes worktree + empty thread dir + revokes admission, leaving main checkout intact
      const removeOutcome = await bridgeMod.executeDesktopWorktreeCommand(
        encodeDesktopWorktreeCommand({ action: "remove", threadId: "thr_e2e_1" }),
        {
          realRoots: [realWsRoot],
          worktreeOpts: wtOpts,
          onRevokeWorktree: (p: string) => admitted.delete(p)
        }
      )
      assert.strictEqual(removeOutcome.exitCode, 0)
      const removeRes = JSON.parse(removeOutcome.stdout) as {
        ok: boolean
        removed: Array<{ worktreePath: string }>
        removedThreadDir: boolean
      }
      assert.isTrue(removeRes.ok)
      assert.strictEqual(removeRes.removed.length, 1)
      assert.isTrue(removeRes.removedThreadDir)
      assert.isFalse(fs.existsSync(ensureRes.worktreePath))
      assert.isFalse(fs.existsSync(path.dirname(ensureRes.worktreePath)))
      assert.isFalse(admitted.has(ensureRes.worktreePath))

      // Confirm list is now empty and main checkout is still untouched
      const listAfter = JSON.parse(
        (
          await bridgeMod.executeDesktopWorktreeCommand(
            encodeDesktopWorktreeCommand({ action: "list" }),
            { realRoots: [realWsRoot], worktreeOpts: wtOpts }
          )
        ).stdout
      ) as { ok: boolean; worktrees: Array<unknown> }
      assert.isTrue(listAfter.ok)
      assert.strictEqual(listAfter.worktrees.length, 0)
      assert.strictEqual(await fsp.readFile(mainDirtyFile, "utf8"), "do not clobber chris main checkout\n")
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("intercepts __oa_worktree__ in-process in Convex & HTTP relays and dynamically admits created worktrees for subsequent execs", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../public/desktop-host-bridge.mjs")

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-wt-relay-"))
    const bareRemote = path.join(tmpRoot, "origin.git")
    const wsRoot = path.join(tmpRoot, "workspace")
    const mainRepo = path.join(wsRoot, "openagents")
    const wtRoot = path.join(tmpRoot, "worktrees")
    await fsp.mkdir(bareRemote, { recursive: true })
    await fsp.mkdir(mainRepo, { recursive: true })

    try {
      gitSync(bareRemote, ["init", "--bare", "-b", "main"])
      gitSync(mainRepo, ["init", "-b", "main"])
      await fsp.writeFile(path.join(mainRepo, "index.txt"), "hello\n", "utf8")
      gitSync(mainRepo, ["add", "index.txt"])
      gitSync(mainRepo, ["commit", "-m", "init"])
      gitSync(mainRepo, ["remote", "add", "origin", bareRemote])
      gitSync(mainRepo, ["push", "-u", "origin", "main"])
      // Add GitHub slug remote so discoverLocalRepos resolves exact owner/repo without hitting the internet on fetch origin
      gitSync(mainRepo, ["remote", "add", "github", "https://github.com/OpenAgentsInc/openagents.git"])

      const realWs = await fsp.realpath(wsRoot)
      const ensureCmd = encodeDesktopWorktreeCommand({
        action: "ensure",
        repo: "OpenAgentsInc/openagents",
        branch: "oa/relay-test",
        threadId: "thr_relay_1"
      })
      const expectedWtPath = path.join(
        await fsp.realpath(tmpRoot),
        "worktrees",
        "thr_relay_1",
        "openagents"
      )

      // 1. Convex relay: exec #1 is __oa_worktree__ ensure (in-process, no shell);
      //    exec #2 is a shell command with cwd = created worktreePath (passes dynamic NIP-WS admission!);
      //    exec #3 is a shell command with cwd = bare wtRoot (refused outside_workspace!).
      const mutations: Array<{ fn: string; args: Record<string, unknown> }> = []
      const shellCalls: Array<{ command: string; cwd: string }> = []
      let pushPending: ((items: Array<Record<string, unknown>>) => void) | null = null
      let stage = 0

      const fakeConvex = {
        setAuth: (_fetchToken: unknown, onChange?: (authed: boolean) => void) => {
          queueMicrotask(() => onChange?.(true))
        },
        mutation: async (fnRef: string, args: Record<string, unknown>) => {
          mutations.push({ fn: fnRef, args })
          if (fnRef === "desktop:registerHost") return { hostId: args["hostId"], epoch: 1 }
          if (fnRef === "desktop:issueGrant") return { grantId: "grt_wt_1", epoch: 1 }
          if (fnRef === "desktop:claimExec") {
            const id = String(args["execId"])
            if (id === "exe_wt_1") {
              return { execId: id, grantId: "grt_wt_1", epoch: 1, cwd: realWs, command: ensureCmd, timeoutMs: 30_000 }
            }
            if (id === "exe_wt_2") {
              return { execId: id, grantId: "grt_wt_1", epoch: 1, cwd: expectedWtPath, command: "pwd", timeoutMs: 10_000 }
            }
            return { execId: id, grantId: "grt_wt_1", epoch: 1, cwd: wtRoot, command: "ls", timeoutMs: 10_000 }
          }
          if (fnRef === "desktop:completeExec") {
            if (args["execId"] === "exe_wt_1" && stage === 0) {
              stage = 1
              pushPending?.([
                { execId: "exe_wt_2", grantId: "grt_wt_1", epoch: 1, cwd: expectedWtPath, command: "pwd", timeoutMs: 10_000 },
                { execId: "exe_wt_3", grantId: "grt_wt_1", epoch: 1, cwd: wtRoot, command: "ls", timeoutMs: 10_000 }
              ])
            }
          }
          return { ok: true }
        },
        onUpdate: (_fnRef: string, _args: unknown, cb: (items: Array<Record<string, unknown>>) => void) => {
          pushPending = cb
          queueMicrotask(() =>
            cb([{ execId: "exe_wt_1", grantId: "grt_wt_1", epoch: 1, cwd: realWs, command: ensureCmd, timeoutMs: 30_000 }])
          )
          return () => {}
        },
        close: async () => {}
      }

      await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs(
          [
            "--origin",
            "https://openagents.com",
            "--token",
            "tok",
            "--host-id",
            "host_wt_convex",
            "--workspace",
            realWs,
            "--max-runs",
            "1",
            "--once"
          ],
          {}
        ),
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ token: "jwt", expiresAtMs: Date.now() + 600_000, convexUrl: "https://convex.example" }),
              { status: 200 }
            ),
          createClientImpl: () => fakeConvex,
          makeFunctionRefImpl: (name: string) => name,
          runCommandImpl: async (command: string, cwd: string) => {
            shellCalls.push({ command, cwd })
            return { status: "completed", exitCode: 0, signal: null, stdout: `${cwd}\n`, stderr: "", durationMs: 5 }
          },
          worktreeOpts: { worktreeRoot: wtRoot }
        }
      )

      const regMut = mutations.find((m) => m.fn === "desktop:registerHost")
      assert.isDefined(regMut)
      assert.include(regMut!.args["capabilities"] as Array<string>, DESKTOP_WORKTREE_CAPABILITY)

      const complete1 = mutations.find((m) => m.fn === "desktop:completeExec" && m.args["execId"] === "exe_wt_1")
      const complete2 = mutations.find((m) => m.fn === "desktop:completeExec" && m.args["execId"] === "exe_wt_2")
      const complete3 = mutations.find((m) => m.fn === "desktop:completeExec" && m.args["execId"] === "exe_wt_3")

      assert.isDefined(complete1)
      assert.strictEqual(complete1!.args["exitCode"], 0)
      const parsedEnsureOut = JSON.parse(String(complete1!.args["stdout"])) as { ok: boolean; worktreePath: string }
      assert.isTrue(parsedEnsureOut.ok)
      assert.strictEqual(parsedEnsureOut.worktreePath, expectedWtPath)

      assert.isDefined(complete2)
      assert.strictEqual(complete2!.args["status"], "completed")
      assert.strictEqual(complete2!.args["exitCode"], 0)

      assert.isDefined(complete3)
      assert.strictEqual(complete3!.args["status"], "refused")
      assert.strictEqual(complete3!.args["refusalCode"], "outside_workspace")

      // Shell was ONLY invoked for exe_wt_2 (NOT for __oa_worktree__ ensure, NOT for refused exe_wt_3)
      assert.deepStrictEqual(shellCalls, [{ command: "pwd", cwd: expectedWtPath }])

      // 2. HTTP long-poll relay also intercepts __oa_worktree__ list in-process without calling shell
      let httpShellCalled = false
      const httpSubmitted: Array<Record<string, unknown>> = []
      const listCmd = encodeDesktopWorktreeCommand({ action: "list" })
      await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs(
          [
            "--origin",
            "https://openagents.com",
            "--token",
            "tok",
            "--host-id",
            "host_wt_http",
            "--workspace",
            realWs,
            "--http-only",
            "--once"
          ],
          {}
        ),
        {
          fetchImpl: async (url: string, init?: RequestInit) => {
            const pathname = new URL(url).pathname
            if (pathname === "/api/desktop/hosts/register") {
              return new Response(JSON.stringify({ host: { id: "host_wt_http", epoch: 0 } }), { status: 200 })
            }
            if (pathname.endsWith("/grants")) {
              return new Response(JSON.stringify({ grant: { id: "grt_http_wt", epoch: 0 } }), { status: 201 })
            }
            if (pathname.endsWith("/poll")) {
              return new Response(
                JSON.stringify({
                  epoch: 0,
                  request: {
                    requestId: "req_http_wt_1",
                    grantId: "grt_http_wt",
                    epoch: 0,
                    cwd: realWs,
                    command: listCmd,
                    timeoutMs: 10_000
                  }
                }),
                { status: 200 }
              )
            }
            if (pathname.includes("/results/")) {
              httpSubmitted.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
              return new Response(JSON.stringify({ ok: true }), { status: 200 })
            }
            return new Response("{}", { status: 200 })
          },
          runCommandImpl: async () => {
            httpShellCalled = true
            return { status: "completed", exitCode: 0, stdout: "", stderr: "", durationMs: 1 }
          },
          worktreeOpts: { worktreeRoot: wtRoot }
        }
      )

      assert.isFalse(httpShellCalled)
      assert.strictEqual(httpSubmitted.length, 1)
      assert.strictEqual(httpSubmitted[0]!["exitCode"], 0)
      const httpListOut = JSON.parse(String(httpSubmitted[0]!["stdout"])) as {
        ok: boolean
        worktrees: Array<{ threadId: string }>
      }
      assert.isTrue(httpListOut.ok)
      assert.strictEqual(httpListOut.worktrees.length, 1)
      assert.strictEqual(httpListOut.worktrees[0]!.threadId, "thr_relay_1")
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("oa-desktop.cjs worktree subcommand parses flags, selects worktree_iso hosts, dispatches __oa_worktree__, and formats output", async () => {
    const oaDesktop = require("../sandbox/oa-desktop.cjs") as {
      DESKTOP_WORKTREE_COMMAND_PREFIX: string
      DESKTOP_WORKTREE_CAPABILITY: string
      parseWorktreeArgs: (args: Array<string>) => Record<string, unknown>
      selectWorktreeHost: (hosts: Array<Record<string, unknown>>, selector?: string) => Record<string, unknown>
      runWorktreeCommand: (
        transport: Record<string, unknown>,
        parsedArgs: Record<string, unknown>,
        deps: Record<string, unknown>
      ) => Promise<{ ok: boolean; status: number; host?: { label: string }; body: Record<string, unknown> }>
      formatWorktreeOutput: (data: Record<string, unknown>, hostLabel: string) => string
    }

    assert.strictEqual(oaDesktop.DESKTOP_WORKTREE_COMMAND_PREFIX, DESKTOP_WORKTREE_COMMAND_PREFIX)
    assert.strictEqual(oaDesktop.DESKTOP_WORKTREE_CAPABILITY, DESKTOP_WORKTREE_CAPABILITY)

    // 1. CLI arg parsing
    const parsedEnsure = oaDesktop.parseWorktreeArgs([
      "ensure",
      "--host",
      "coderos-4080",
      "--repo",
      "OpenAgentsInc/openagents",
      "--branch",
      "oa/psionic-14155",
      "--thread",
      "thr_1234",
      "--base-ref",
      "main",
      "--json",
      "--http-only"
    ])
    assert.isTrue(Boolean(parsedEnsure["ok"]))
    assert.strictEqual(parsedEnsure["hostId"], "coderos-4080")
    assert.isTrue(Boolean(parsedEnsure["asJson"]))
    assert.deepStrictEqual(parsedEnsure["request"], {
      action: "ensure",
      repo: "OpenAgentsInc/openagents",
      branch: "oa/psionic-14155",
      threadId: "thr_1234",
      baseRef: "main"
    })

    const parsedList = oaDesktop.parseWorktreeArgs(["list", "--thread", "thr_1234"])
    assert.isTrue(Boolean(parsedList["ok"]))
    assert.deepStrictEqual(parsedList["request"], { action: "list", threadId: "thr_1234" })

    const parsedStatus = oaDesktop.parseWorktreeArgs(["status", "--thread", "thr_1234", "--repo", "OpenAgentsInc/openagents"])
    assert.isTrue(Boolean(parsedStatus["ok"]))
    assert.deepStrictEqual(parsedStatus["request"], {
      action: "status",
      threadId: "thr_1234",
      repo: "OpenAgentsInc/openagents"
    })

    const parsedRemove = oaDesktop.parseWorktreeArgs(["remove", "--thread", "thr_1234"])
    assert.isTrue(Boolean(parsedRemove["ok"]))
    assert.deepStrictEqual(parsedRemove["request"], { action: "remove", threadId: "thr_1234" })

    // Missing required flags fail cleanly
    assert.isFalse(Boolean(oaDesktop.parseWorktreeArgs(["ensure", "--repo", "OpenAgentsInc/openagents"])["ok"]))
    assert.isFalse(Boolean(oaDesktop.parseWorktreeArgs(["status"])["ok"]))
    assert.isFalse(Boolean(oaDesktop.parseWorktreeArgs(["bogus"])["ok"]))

    // 2. Host selection prefers online host with worktree_iso
    const legacyHost = {
      id: "host_legacy",
      label: "legacy-box",
      hostname: "legacy-box",
      online: true,
      capabilities: ["terminal"],
      activeGrants: [{ id: "gr_1", rights: ["terminal"] }]
    }
    const modernHost = {
      id: "host_gpu",
      label: "coderos-4080",
      hostname: "coderos-4080",
      online: true,
      capabilities: ["terminal", DESKTOP_WORKTREE_CAPABILITY],
      activeGrants: [{ id: "gr_2", rights: ["terminal"] }]
    }
    const autoPicked = oaDesktop.selectWorktreeHost([legacyHost, modernHost], undefined)
    assert.isTrue(Boolean(autoPicked["ok"]))
    assert.strictEqual((autoPicked["host"] as Record<string, unknown>)["id"], "host_gpu")

    const noCapPicked = oaDesktop.selectWorktreeHost([legacyHost], undefined)
    assert.isFalse(Boolean(noCapPicked["ok"]))
    assert.strictEqual(noCapPicked["code"], "worktree_iso_unavailable")

    // 3. Dispatch over sandbox transport + formatting
    const sentBodies: Array<Record<string, unknown>> = []
    const transport = {
      mode: "sandbox",
      baseUrl: "http://127.0.0.1:9999",
      headers: { "x-oa-session-secret": "sec" },
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
    }
    const ensurePayload = {
      ok: true,
      action: "ensure",
      threadId: "thr_1234",
      repo: "openagentsinc/openagents",
      repoDir: "openagents",
      baseRepo: "/home/chris/openagents",
      worktreePath: "/home/chris/.openagents/worktrees/thr_1234/openagents",
      branch: "oa/psionic-14155",
      baseRef: "main",
      startPoint: "origin/main",
      head: "abcdef1234567890",
      created: true,
      reused: false,
      fetched: true,
      coaxBinLinked: true
    }

    const runRes = await oaDesktop.runWorktreeCommand(transport, parsedEnsure, {
      fetchImpl: async (url: string, init?: RequestInit) => {
        if (url.endsWith("/local/desktop/hosts")) {
          return new Response(JSON.stringify({ hosts: [legacyHost, modernHost] }), { status: 200 })
        }
        if (url.endsWith("/local/desktop/exec")) {
          sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
          return new Response(
            JSON.stringify({
              ok: true,
              status: "completed",
              exitCode: 0,
              stdout: `${JSON.stringify(ensurePayload)}\n`,
              stderr: ""
            }),
            { status: 200 }
          )
        }
        return new Response("not found", { status: 404 })
      }
    })
    assert.isTrue(runRes.ok)
    assert.strictEqual(sentBodies.length, 1)
    assert.strictEqual(sentBodies[0]!["hostId"], "host_gpu")
    assert.strictEqual(
      sentBodies[0]!["command"],
      `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify(parsedEnsure["request"])}`
    )

    // Output formatting checks for all 4 actions
    const fmtEnsure = oaDesktop.formatWorktreeOutput(ensurePayload, "coderos-4080")
    assert.include(fmtEnsure, "Worktree created on coderos-4080")
    assert.include(fmtEnsure, "/home/chris/.openagents/worktrees/thr_1234/openagents")
    assert.include(fmtEnsure, "coax/bin: linked")

    const fmtList = oaDesktop.formatWorktreeOutput(
      {
        ok: true,
        action: "list",
        worktrees: [
          {
            threadId: "thr_1234",
            repoDir: "openagents",
            branch: "oa/psionic-14155",
            head: "abcdef123456",
            dirty: true,
            worktreePath: "/home/chris/.openagents/worktrees/thr_1234/openagents"
          }
        ]
      },
      "coderos-4080"
    )
    assert.include(fmtList, "thr_1234/openagents")
    assert.include(fmtList, "[dirty]")

    const fmtStatus = oaDesktop.formatWorktreeOutput(
      {
        ok: true,
        action: "status",
        threadId: "thr_1234",
        repo: "openagentsinc/openagents",
        branch: "oa/psionic-14155",
        head: "abcdef123456",
        worktreePath: "/home/chris/.openagents/worktrees/thr_1234/openagents",
        dirty: true,
        status: " M psionic/lib/ir.coax"
      },
      "coderos-4080"
    )
    assert.include(fmtStatus, "M psionic/lib/ir.coax")

    const fmtRemove = oaDesktop.formatWorktreeOutput(
      {
        ok: true,
        action: "remove",
        threadId: "thr_1234",
        removed: [{ worktreePath: "/home/chris/.openagents/worktrees/thr_1234/openagents" }],
        removedThreadDir: true
      },
      "coderos-4080"
    )
    assert.include(fmtRemove, "Removed 1 worktree(s)")
    assert.include(fmtRemove, "cleaned empty thread directory")
  })

  it("advertises oa-desktop worktree in workspace-manifest.ts ONLY when an online host advertises worktree_iso", () => {
    const withoutCap = formatWorkspaceManifest("/workspace/s1", [], [
      {
        id: "host_1",
        label: "LegacyHost",
        hostname: "legacy.lan",
        platform: "linux",
        arch: "x64",
        online: true,
        workspaceRoots: ["/home/chris/openagents"],
        capabilities: ["terminal"]
      }
    ])
    assert.notInclude(withoutCap, "oa-desktop worktree ensure")

    const offlineWithCap = formatWorkspaceManifest("/workspace/s1", [], [
      {
        id: "host_2",
        label: "OfflineGpu",
        hostname: "offline-gpu.lan",
        platform: "linux",
        arch: "x64",
        online: false,
        workspaceRoots: ["/home/chris/openagents"],
        capabilities: ["terminal", DESKTOP_WORKTREE_CAPABILITY]
      }
    ])
    assert.notInclude(offlineWithCap, "oa-desktop worktree ensure")

    const onlineWithCap = formatWorkspaceManifest("/workspace/s1", [], [
      {
        id: "host_3",
        label: "coderos-4080",
        hostname: "coderos-4080",
        platform: "linux",
        arch: "x64",
        online: true,
        workspaceRoots: ["/home/chris/openagents"],
        capabilities: ["terminal", DESKTOP_WORKTREE_CAPABILITY]
      }
    ])
    assert.include(
      onlineWithCap,
      "oa-desktop worktree ensure --host <label> --repo <owner/repo> --branch <branch> --thread <id>"
    )
    assert.include(onlineWithCap, "`coderos-4080`")
  })
})
