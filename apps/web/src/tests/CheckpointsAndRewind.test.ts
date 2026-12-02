import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import {
  captureGitCheckpointAtRoot,
  generateGitTextAtRoot,
  getWorkspaceDiffAtRoot,
  getWorkspaceGitStatusAtRoot,
  handleSandboxWorkspaceRequest,
  listGitCheckpointsAtRoot,
  restoreGitCheckpointAtRoot,
  runWorkspaceGitActionAtRoot,
  writeWorkspaceFileAtRoot
} from "../sandbox/workspace.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { WORKBENCH_ROUTE_SPECS, WorkbenchRoutes } from "../server/routes/workbenchRoutes.ts"
import { WORKSPACE_PROXY_ROUTE_SPECS, WorkspaceProxyRoutes } from "../server/routes/workspaceProxyRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { TURN_STATE_COMPLETED } from "@openagentsinc/shared/turn-recovery.ts"
import {
  buildBaselineCheckpointRef,
  buildCheckpointRef,
  DESKTOP_WORKSPACE_CAPABILITY,
  DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
  DESKTOP_WORKSPACE_GIT_CAPABILITY,
  DESKTOP_WORKSPACE_WRITE_CAPABILITY
} from "@openagentsinc/shared/workspace.ts"

const SESSION_SECRET = "workbench-test-secret-0123456789"

const makeCookieFor = (accountId: string, label: string): string => {
  const token = signSessionToken(
    {
      accountId,
      kind: "person",
      label,
      email: `${label.toLowerCase()}@openagents.com`
    },
    SESSION_SECRET
  )
  return `${SESSION_COOKIE_NAME}=${token}`
}

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@openagents.com"
    }
  }).trim()

const initTempRepo = (dir: string, files: Record<string, string>, branch = "main"): void => {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, ["init", "-b", branch])
  git(dir, ["config", "user.name", "Test User"])
  git(dir, ["config", "user.email", "test@openagents.com"])
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, "utf8")
  }
  git(dir, ["add", "-A"])
  git(dir, ["commit", "-m", "initial commit"])
}

const makeWorkbenchServer = async (opts: {
  readonly workspaceRoot?: string
  readonly backendLayer?: Layer.Layer<WorkerBackend>
  readonly desktopHub?: ReturnType<typeof DesktopHostHub.makeMemory>
  readonly teamStore?: ReturnType<typeof TeamProjectStore.makeMemory>
  readonly ghPrService?: ReturnType<typeof GitHubPrService.make>
}) => {
  const store = await Effect.runPromise(
    Effect.gen(function*() {
      return yield* SessionEventStore
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )
  const teamStore = opts.teamStore ?? TeamProjectStore.makeMemory()
  const projectWorkspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
  const desktopHub = opts.desktopHub ?? DesktopHostHub.makeMemory()
  const syncTokens = SyncTokenService.makeEphemeral()
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SESSION_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )
  const ghPrLayer = Layer.succeed(
    GitHubPrService,
    opts.ghPrService ?? GitHubPrService.make()
  )
  const baseLayer = Layer.mergeAll(
    authLayer,
    ghPrLayer,
    Layer.succeed(SessionEventStore, store),
    Layer.succeed(TeamProjectStore, teamStore),
    Layer.succeed(ProjectWorkspaceStore, projectWorkspaceStore),
    Layer.succeed(DesktopHostHub, desktopHub),
    Layer.succeed(SyncTokenService, syncTokens),
    opts.backendLayer ?? WorkerBackend.layerUnattached(),
    opts.workspaceRoot ? WorkspaceService.layerAt(opts.workspaceRoot) : WorkspaceService.layerFromEnv
  )
  const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const routerLayer = Layer.mergeAll(WorkspaceProxyRoutes, WorkbenchRoutes).pipe(
    Layer.provide(servicesLayer),
    Layer.provide(HttpServer.layerServices)
  )
  const web = HttpRouter.toWebHandler(routerLayer)
  return {
    store,
    teamStore,
    desktopHub,
    handler: web.handler,
    dispose: web.dispose
  }
}

describe("Issue #32: Per-Turn Hidden Git Checkpoints, 4-Source Diffs, File Save, Stacked Git & Rewind", () => {
  it("validates route auth specs and byte-identity of desktop host bridges", () => {
    assert.strictEqual(WORKSPACE_PROXY_ROUTE_SPECS.length, 3)
    assert.strictEqual(WORKBENCH_ROUTE_SPECS.length, 7)
    for (const spec of WORKBENCH_ROUTE_SPECS) {
      assert.isTrue(isValidRouteAuthScope(spec.authScope), `Invalid scope for ${spec.path}`)
    }
    const repoRoot = path.resolve(import.meta.dirname, "../..")
    const scriptsBridge = fs.readFileSync(path.join(repoRoot, "scripts/desktop-host-bridge.mjs"))
    const publicBridge = fs.readFileSync(path.join(repoRoot, "public/desktop-host-bridge.mjs"))
    assert.isTrue(
      scriptsBridge.equals(publicBridge),
      "scripts/desktop-host-bridge.mjs and public/desktop-host-bridge.mjs must be byte-identical"
    )
  })

  it("captures hidden Git ref checkpoints without mutating real .git/index, diffs 4 sources, and restores cleanly", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ckpt-test-"))
    try {
      initTempRepo(tmp, {
        "src/app.ts": "export const version = 1\n",
        "src/app.test.ts": "export const ok = true\n"
      })

      // Stage a file in real index to prove checkpoint capture NEVER disturbs .git/index
      fs.writeFileSync(path.join(tmp, "src/staged.ts"), "export const staged = true\n", "utf8")
      git(tmp, ["add", "src/staged.ts"])
      const indexBefore = git(tmp, ["diff", "--cached", "--name-only"])
      assert.strictEqual(indexBefore, "src/staged.ts")

      const threadId = "sess_ckpt_1"
      const baseCap = await captureGitCheckpointAtRoot(tmp, {
        threadId,
        turnId: "baseline",
        isBaseline: true,
        source: "local"
      })
      assert.strictEqual(baseCap.status, "ready")
      assert.strictEqual(baseCap.ref, buildBaselineCheckpointRef(threadId))

      // Real index untouched!
      assert.strictEqual(git(tmp, ["diff", "--cached", "--name-only"]), "src/staged.ts")

      // Turn 1 edits app.ts and adds untracked note.txt
      fs.writeFileSync(path.join(tmp, "src/app.ts"), "export const version = 2\n", "utf8")
      fs.writeFileSync(path.join(tmp, "note.txt"), "turn 1 note\n", "utf8")
      const t1Cap = await captureGitCheckpointAtRoot(tmp, {
        threadId,
        turnId: "trn_1",
        source: "local"
      })
      assert.strictEqual(t1Cap.status, "ready")
      assert.strictEqual(t1Cap.ref, buildCheckpointRef(threadId, "trn_1"))

      // Turn 2 edits app.ts again and adds turn2.txt
      fs.writeFileSync(path.join(tmp, "src/app.ts"), "export const version = 3\n  \n", "utf8")
      fs.writeFileSync(path.join(tmp, "turn2.txt"), "created in turn 2\n", "utf8")
      const t2Cap = await captureGitCheckpointAtRoot(tmp, {
        threadId,
        turnId: "trn_2",
        source: "local"
      })
      assert.strictEqual(t2Cap.status, "ready")

      const listed = await listGitCheckpointsAtRoot(tmp, { threadId })
      assert.strictEqual(listed.length, 3)
      assert.strictEqual(listed[0]!.turnId, "baseline")
      assert.strictEqual(listed[1]!.turnId, "trn_1")
      assert.strictEqual(listed[2]!.turnId, "trn_2")

      // Source 1: Turn diff for trn_2 shows diff between trn_1 and trn_2
      const turnDiff = await getWorkspaceDiffAtRoot(tmp, {
        source: "turn",
        threadId,
        turnId: "trn_2"
      })
      assert.strictEqual(turnDiff.diffSource, "turn")
      assert.isTrue(turnDiff.files.some((f) => f.path === "src/app.ts"))
      assert.isTrue(turnDiff.files.some((f) => f.path === "turn2.txt"))

      // Source 2: Uncommitted diff + ignoreWhitespace check
      const wsOnlyFile = path.join(tmp, "src/app.test.ts")
      fs.writeFileSync(wsOnlyFile, "export const ok = true    \n", "utf8")
      const withWs = await getWorkspaceDiffAtRoot(tmp, { source: "uncommitted" })
      assert.isTrue(withWs.files.some((f) => f.path === "src/app.test.ts"))
      const noWs = await getWorkspaceDiffAtRoot(tmp, { source: "uncommitted", ignoreWhitespace: true })
      const testEntryNoWs = noWs.files.find((f) => f.path === "src/app.test.ts")
      assert.isTrue(!testEntryNoWs || (testEntryNoWs.additions === 0 && testEntryNoWs.deletions === 0))

      // Source 3: Branch vs. Base diff on a feature branch
      git(tmp, ["checkout", "-b", "feat/demo"])
      fs.writeFileSync(path.join(tmp, "src/feature.ts"), "export const feat = 1\n", "utf8")
      git(tmp, ["add", "src/feature.ts"])
      git(tmp, ["commit", "-m", "feat: add feature module"])
      const branchDiff = await getWorkspaceDiffAtRoot(tmp, { source: "branch", baseRef: "main" })
      assert.strictEqual(branchDiff.diffSource, "branch")
      assert.strictEqual(branchDiff.baseRef, "main")
      assert.isTrue(branchDiff.files.some((f) => f.path === "src/feature.ts"))

      // Source 4: Individual Commit diff (commits list populated)
      const headSha = git(tmp, ["rev-parse", "HEAD"])
      const commitDiff = await getWorkspaceDiffAtRoot(tmp, { source: "commit", commitSha: headSha })
      assert.strictEqual(commitDiff.diffSource, "commit")
      assert.strictEqual(commitDiff.commitSha, headSha)
      assert.isTrue((commitDiff.commits?.length ?? 0) >= 2)
      assert.deepStrictEqual(
        commitDiff.files.map((f) => f.path).sort(),
        ["src/feature.ts", "src/staged.ts"]
      )

      // Safe reject when requireIsolatedWorktree is true on shared checkout (BEFORE touching disk!)
      let sharedErr: unknown = null
      try {
        await restoreGitCheckpointAtRoot(tmp, {
          threadId,
          turnId: "trn_1",
          ref: buildCheckpointRef(threadId, "trn_1"),
          requireIsolatedWorktree: true
        })
      } catch (e) {
        sharedErr = e
      }
      assert.isNotNull(sharedErr)
      assert.include(String(sharedErr), "isolated worktree")
      // Disk completely untouched!
      assert.isTrue(fs.existsSync(path.join(tmp, "turn2.txt")))

      // Restore to trn_1 & prune trn_2 ref
      const restored = await restoreGitCheckpointAtRoot(tmp, {
        threadId,
        turnId: "trn_1",
        ref: buildCheckpointRef(threadId, "trn_1"),
        pruneRefs: [buildCheckpointRef(threadId, "trn_2")],
        requireIsolatedWorktree: false
      })
      assert.isTrue(restored.ok)
      assert.deepStrictEqual(restored.prunedRefs, [buildCheckpointRef(threadId, "trn_2")])
      assert.strictEqual(fs.readFileSync(path.join(tmp, "src/app.ts"), "utf8"), "export const version = 2\n")
      assert.isTrue(fs.existsSync(path.join(tmp, "note.txt")))
      assert.isFalse(fs.existsSync(path.join(tmp, "turn2.txt")))
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("enforces file write security guards (traversal, symlink, .git, viewer 403) and saves atomically", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-write-test-"))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "oa-outside-"))
    try {
      initTempRepo(tmp, { "README.md": "# Hello\n" })
      fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret", "utf8")
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(tmp, "escape-link.txt"))

      // Direct security checks
      let err: unknown = null
      try {
        await writeWorkspaceFileAtRoot(tmp, "../outside.txt", "pwned")
      } catch (e) {
        err = e
      }
      assert.include(String(err), "traversal")

      err = null
      try {
        await writeWorkspaceFileAtRoot(tmp, "escape-link.txt", "pwned")
      } catch (e) {
        err = e
      }
      assert.include(String(err).toLowerCase(), "symlink")
      assert.strictEqual(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "top-secret")

      err = null
      try {
        await writeWorkspaceFileAtRoot(tmp, ".git/config", "corrupt")
      } catch (e) {
        err = e
      }
      assert.include(String(err), ".git")

      // Permission-gated PUT /api/workspace/file via WorkbenchRoutes
      const teamStore = TeamProjectStore.makeMemory()
      const team = await Effect.runPromise(
        teamStore.createTeam("acct_owner", { name: "Alpha" })
      )
      const invite = await Effect.runPromise(
        teamStore.inviteMember("acct_owner", team.id, {
          email: "viewer@openagents.com",
          role: "viewer"
        })
      )
      assert.isNotNull(invite.invitation)
      await Effect.runPromise(teamStore.acceptInvitation("acct_viewer", invite.invitation!.id))
      const server = await makeWorkbenchServer({ workspaceRoot: tmp, teamStore })
      try {
        await Effect.runPromise(
          server.store.createConversation("acct_owner", {
            id: "sess_write_1",
            title: "Write Test",
            teamId: team.id
          })
        )

        // Viewer rejected 403 read_only
        const viewerRes = await server.handler(
          new Request("http://localhost/api/workspace/file", {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              cookie: makeCookieFor("acct_viewer", "Viewer")
            },
            body: JSON.stringify({
              sessionId: "sess_write_1",
              path: "README.md",
              content: "# Unauthorized\n"
            })
          })
        )
        assert.strictEqual(viewerRes.status, 403)
        const viewerBody = (await viewerRes.json()) as { code: string }
        assert.strictEqual(viewerBody.code, "read_only")
        assert.strictEqual(fs.readFileSync(path.join(tmp, "README.md"), "utf8"), "# Hello\n")

        // Owner saves cleanly
        const ownerRes = await server.handler(
          new Request("http://localhost/api/workspace/file", {
            method: "PUT",
            headers: {
              "content-type": "application/json",
              cookie: makeCookieFor("acct_owner", "Owner")
            },
            body: JSON.stringify({
              sessionId: "sess_write_1",
              path: "README.md",
              content: "# Updated by Editor\n"
            })
          })
        )
        assert.strictEqual(ownerRes.status, 200)
        assert.strictEqual(fs.readFileSync(path.join(tmp, "README.md"), "utf8"), "# Updated by Editor\n")
      } finally {
        await server.dispose()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it("executes stacked git actions (branch switch/create, worktree toggle, commit_push_pr) with streaming hook output and generated text", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-git-actions-"))
    const bareRemote = path.join(tmp, "origin.git")
    const repoDir = path.join(tmp, "repo")
    const wtRoot = path.join(tmp, "worktrees")
    try {
      fs.mkdirSync(bareRemote, { recursive: true })
      git(bareRemote, ["init", "--bare", "-b", "main"])
      initTempRepo(repoDir, { "index.ts": "export const x = 1\n" }, "main")
      git(repoDir, ["remote", "add", "origin", bareRemote])
      git(repoDir, ["push", "-u", "origin", "main"])

      // Install executable pre-commit hook emitting hook lines
      const hookPath = path.join(repoDir, ".git/hooks/pre-commit")
      fs.writeFileSync(hookPath, "#!/bin/sh\necho 'pre-commit: lint passed'\nexit 0\n", { mode: 0o755 })

      // Branch create & switch
      const createdBr = await runWorkspaceGitActionAtRoot(repoDir, {
        action: "create_branch",
        branch: "feat/stacked-test"
      })
      assert.isTrue(createdBr.ok)
      assert.strictEqual(createdBr.branch, "feat/stacked-test")

      // Modify file & generate deterministic commit/PR text
      fs.writeFileSync(path.join(repoDir, "index.ts"), "export const x = 2\n", "utf8")
      const generated = await generateGitTextAtRoot(repoDir)
      assert.include(generated.commitMessage, "index.ts")
      assert.include(generated.prBody, "index.ts")

      // Stream SSE hook output via POST /api/workspace/git/action + mock GitHub PR service
      const ghPrMock = GitHubPrService.make({
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              number: 99,
              title: generated.prTitle,
              html_url: "https://github.com/OpenAgentsInc/demo/pull/99",
              state: "open",
              draft: false,
              head: { ref: "feat/stacked-test", sha: "abc1234" },
              base: { ref: "main" }
            }),
            { status: 201, headers: { "content-type": "application/json" } }
          )) as typeof fetch
      })
      const teamStore = TeamProjectStore.makeMemory()
      const project = await Effect.runPromise(
        teamStore.upsertProject("acct_owner", {
          name: "Demo",
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      )
      const server = await makeWorkbenchServer({
        workspaceRoot: repoDir,
        teamStore,
        ghPrService: {
          ...ghPrMock,
          resolveToken: () => Effect.succeed("gho_test_token")
        }
      })
      try {
        await Effect.runPromise(
          server.store.createConversation("acct_owner", {
            id: "sess_git_1",
            title: "Git Action Session",
            projectId: project.id
          })
        )

        const sseRes = await server.handler(
          new Request("http://localhost/api/workspace/git/action", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "text/event-stream",
              cookie: makeCookieFor("acct_owner", "Owner")
            },
            body: JSON.stringify({
              sessionId: "sess_git_1",
              action: "commit_push_pr",
              commitMessage: generated.commitMessage,
              prTitle: generated.prTitle,
              prBody: generated.prBody
            })
          })
        )
        assert.strictEqual(sseRes.status, 200)
        const sseBody = await sseRes.text()
        assert.include(sseBody, "event: line")
        assert.include(sseBody, "pre-commit: lint passed")
        assert.include(sseBody, "event: result")
        assert.include(sseBody, "https://github.com/OpenAgentsInc/demo/pull/99")

        // Verify remote actually received the pushed branch!
        const remoteBranches = git(bareRemote, ["branch"])
        assert.include(remoteBranches, "feat/stacked-test")
      } finally {
        await server.dispose()
      }

      // Isolated worktree toggle
      const wtRes = await runWorkspaceGitActionAtRoot(
        repoDir,
        { action: "toggle_worktree", useWorktree: true, branch: "oa/wt-iso" },
        { threadId: "sess_git_1", worktreeRoot: wtRoot }
      )
      assert.isTrue(wtRes.ok)
      assert.isTrue(wtRes.isWorktree)
      assert.isTrue(Boolean(wtRes.worktreePath && fs.existsSync(wtRes.worktreePath)))

      const statusInWt = await getWorkspaceGitStatusAtRoot(wtRes.worktreePath!)
      assert.isTrue(statusInWt.isWorktree)
      assert.strictEqual(statusInWt.branch, "oa/wt-iso")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("enforces honest provider rollback (rejects claude-code before touching disk, supports handoff fork) and rewinds across Cloud Sandbox + Desktop Host", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rewind-e2e-"))
    const sandboxRoot = path.join(tmp, "sandbox")
    const sessionDir = path.join(sandboxRoot, "sess_cloud_rw")
    const desktopRoot = path.join(tmp, "desktop")
    const desktopWtRoot = path.join(tmp, "desktop-wt")
    try {
      // 1. Real Cloud Sandbox bridge HTTP server using handleSandboxWorkspaceRequest
      initTempRepo(sessionDir, { "main.ts": "export const step = 0\n" })
      const bridgeServer = http.createServer((req, res) => {
        void handleSandboxWorkspaceRequest(req, res, { workspaceRoot: sandboxRoot }).then((handled) => {
          if (!handled) {
            res.writeHead(404)
            res.end()
          }
        })
      })
      await new Promise<void>((resolve) => bridgeServer.listen(0, "127.0.0.1", resolve))
      const bridgePort = (bridgeServer.address() as AddressInfo).port
      const remoteLayer = Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: `http://127.0.0.1:${bridgePort}`,
          token: ""
        })
      )

      try {
        const server = await makeWorkbenchServer({ backendLayer: remoteLayer })
        try {
          const cookie = makeCookieFor("acct_chris", "Chris")

          // Seed a claude-code session: MUST reject restoreFiles: true with 409 rollback_unsupported BEFORE touching disk!
          const claudeDir = path.join(sandboxRoot, "sess_claude_rw")
          initTempRepo(claudeDir, { "file.ts": "v1\n" })
          await captureGitCheckpointAtRoot(claudeDir, { threadId: "sess_claude_rw", turnId: "trn_c1", source: "cloud_sandbox" })
          fs.writeFileSync(path.join(claudeDir, "file.ts"), "v2-must-not-be-touched\n", "utf8")
          await Effect.runPromise(
            server.store.createConversation("acct_chris", { id: "sess_claude_rw", title: "Claude Session" })
          )
          await Effect.runPromise(
            server.store.recordTurnStart("acct_chris", {
              id: "trn_c1",
              conversation: "sess_claude_rw",
              request: { task: "First prompt", cwd: claudeDir, harness: "claude-code" }
            })
          )
          await Effect.runPromise(
            server.store.updateTurnState("acct_chris", "trn_c1", { state: TURN_STATE_COMPLETED })
          )
          await Effect.runPromise(
            server.store.recordTurnStart("acct_chris", {
              id: "trn_c2",
              conversation: "sess_claude_rw",
              request: { task: "Second prompt", cwd: claudeDir, harness: "claude-code" }
            })
          )
          await Effect.runPromise(
            server.store.updateTurnState("acct_chris", "trn_c2", { state: TURN_STATE_COMPLETED })
          )

          const rejRes = await server.handler(
            new Request("http://localhost/api/sessions/sess_claude_rw/rewind", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ targetOrdinal: 1, restoreFiles: true })
            })
          )
          assert.strictEqual(rejRes.status, 409)
          const rejBody = (await rejRes.json()) as { code: string; supportsPortableHandoffFork: boolean }
          assert.strictEqual(rejBody.code, "rollback_unsupported")
          assert.isTrue(rejBody.supportsPortableHandoffFork)
          // Disk was NOT touched!
          assert.strictEqual(fs.readFileSync(path.join(claudeDir, "file.ts"), "utf8"), "v2-must-not-be-touched\n")

          // Portable handoff fork succeeds without touching disk!
          const forkRes = await server.handler(
            new Request("http://localhost/api/sessions/sess_claude_rw/rewind", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ targetOrdinal: 1, restoreFiles: false, createHandoffFork: true })
            })
          )
          assert.strictEqual(forkRes.status, 200)
          const forkBody = (await forkRes.json()) as { mode: string; forkedSessionId?: string }
          assert.strictEqual(forkBody.mode, "handoff_fork")
          assert.isTrue(Boolean(forkBody.forkedSessionId))
          assert.strictEqual(fs.readFileSync(path.join(claudeDir, "file.ts"), "utf8"), "v2-must-not-be-touched\n")

          // Seed a Cloud Sandbox oa-worker session with 2 turns + indexed checkpoints
          await Effect.runPromise(
            server.store.createConversation("acct_chris", { id: "sess_cloud_rw", title: "Cloud Rewind" })
          )
          await captureGitCheckpointAtRoot(sessionDir, {
            threadId: "sess_cloud_rw",
            turnId: "baseline",
            isBaseline: true,
            source: "cloud_sandbox"
          })
          fs.writeFileSync(path.join(sessionDir, "main.ts"), "export const step = 1\n", "utf8")
          await Effect.runPromise(
            server.store.recordTurnStart("acct_chris", {
              id: "trn_1",
              conversation: "sess_cloud_rw",
              request: { task: "Step 1 task", cwd: sessionDir, harness: "oa-worker" }
            })
          )
          await Effect.runPromise(
            server.store.updateTurnState("acct_chris", "trn_1", { state: TURN_STATE_COMPLETED })
          )
          const cap1Res = await server.handler(
            new Request("http://localhost/api/sessions/sess_cloud_rw/checkpoints/capture", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ turnId: "trn_1" })
            })
          )
          assert.strictEqual(cap1Res.status, 200)

          fs.writeFileSync(path.join(sessionDir, "main.ts"), "export const step = 2\n", "utf8")
          fs.writeFileSync(path.join(sessionDir, "extra.ts"), "bad edit\n", "utf8")
          await Effect.runPromise(
            server.store.recordTurnStart("acct_chris", {
              id: "trn_2",
              conversation: "sess_cloud_rw",
              request: { task: "Step 2 task", cwd: sessionDir, harness: "oa-worker" }
            })
          )
          // Running turn guard: rejects 409 turn_in_progress while trn_2 is running
          const runningRej = await server.handler(
            new Request("http://localhost/api/sessions/sess_cloud_rw/rewind", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ targetOrdinal: 1, restoreFiles: true })
            })
          )
          assert.strictEqual(runningRej.status, 409)

          await Effect.runPromise(
            server.store.updateTurnState("acct_chris", "trn_2", { state: TURN_STATE_COMPLETED })
          )
          await server.handler(
            new Request("http://localhost/api/sessions/sess_cloud_rw/checkpoints/capture", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ turnId: "trn_2" })
            })
          )

          // List checkpoints merges indexed turns + live git refs
          const listRes = await server.handler(
            new Request("http://localhost/api/sessions/sess_cloud_rw/checkpoints", {
              headers: { cookie }
            })
          )
          assert.strictEqual(listRes.status, 200)
          const listBody = (await listRes.json()) as {
            checkpoints: ReadonlyArray<{ turnId: string; ordinal: number; status: string }>
            supportsConversationRollback: boolean
          }
          assert.strictEqual(listBody.checkpoints.length, 2)
          assert.isTrue(listBody.supportsConversationRollback)

          // Full rewind + restore workspace files to Turn 1!
          const rwRes = await server.handler(
            new Request("http://localhost/api/sessions/sess_cloud_rw/rewind", {
              method: "POST",
              headers: { "content-type": "application/json", cookie },
              body: JSON.stringify({ targetOrdinal: 1, restoreFiles: true })
            })
          )
          assert.strictEqual(rwRes.status, 200)
          const rwBody = (await rwRes.json()) as {
            ok: boolean
            restoredFiles: boolean
            restoredPrompt: string
            rolledBackTurnIds: ReadonlyArray<string>
          }
          assert.isTrue(rwBody.ok)
          assert.isTrue(rwBody.restoredFiles)
          assert.strictEqual(rwBody.restoredPrompt, "Step 2 task")
          assert.deepStrictEqual(rwBody.rolledBackTurnIds, ["trn_2"])
          assert.strictEqual(fs.readFileSync(path.join(sessionDir, "main.ts"), "utf8"), "export const step = 1\n")
          assert.isFalse(fs.existsSync(path.join(sessionDir, "extra.ts")))
        } finally {
          await server.dispose()
        }
      } finally {
        await new Promise<void>((resolve) => bridgeServer.close(() => resolve()))
      }

      // 2. Desktop Host Bridge in-process execution (isolated worktree vs shared checkout safety!)
      const bridgeModulePath: string = "../../scripts/desktop-host-bridge.mjs"
      const bridgeMod = (await import(bridgeModulePath)) as {
        readonly DESKTOP_WORKSPACE_CAPABILITY: string
        readonly DESKTOP_WORKSPACE_WRITE_CAPABILITY: string
        readonly DESKTOP_WORKSPACE_GIT_CAPABILITY: string
        readonly DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY: string
        readonly handleDesktopWorkspaceRequest: (
          req: Record<string, unknown>,
          opts: Record<string, unknown>
        ) => Promise<{
          readonly ok: boolean
          readonly status?: number
          readonly code?: string
          readonly data?: Record<string, unknown>
        }>
        readonly handleDesktopWorktreeRequest: (
          req: Record<string, unknown>,
          opts: Record<string, unknown>
        ) => Promise<{ readonly ok: boolean; readonly worktreePath?: string }>
      }
      initTempRepo(desktopRoot, { "desk.ts": "export const desk = 1\n" })
      const realDesktopRoot = fs.realpathSync(desktopRoot)

      // Shared checkout: capture works, restore MUST reject 409 shared_workspace before touching disk!
      const sharedCap = await bridgeMod.handleDesktopWorkspaceRequest(
        { action: "checkpoint_capture", threadId: "sess_desk_shared", turnId: "trn_d1", cwd: realDesktopRoot },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isTrue(sharedCap.ok)
      fs.writeFileSync(path.join(desktopRoot, "desk.ts"), "export const desk = 999\n", "utf8")
      const sharedRestore = await bridgeMod.handleDesktopWorkspaceRequest(
        {
          action: "checkpoint_restore",
          threadId: "sess_desk_shared",
          turnId: "trn_d1",
          ref: buildCheckpointRef("sess_desk_shared", "trn_d1"),
          cwd: realDesktopRoot
        },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isFalse(sharedRestore.ok)
      assert.strictEqual(sharedRestore.status, 409)
      assert.strictEqual(sharedRestore.code, "shared_workspace")
      assert.strictEqual(fs.readFileSync(path.join(desktopRoot, "desk.ts"), "utf8"), "export const desk = 999\n")

      // Isolated Desktop worktree: toggle_worktree + capture + write_file + restore all succeed cleanly!
      const wtEnsure = await bridgeMod.handleDesktopWorkspaceRequest(
        {
          action: "git_action",
          threadId: "sess_desk_iso",
          cwd: realDesktopRoot,
          request: { action: "toggle_worktree", useWorktree: true }
        },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isTrue(wtEnsure.ok)
      const wtDir = String(wtEnsure.data?.["worktreePath"] ?? "")
      assert.isTrue(wtDir.length > 0)
      const writeRes = await bridgeMod.handleDesktopWorkspaceRequest(
        { action: "write_file", threadId: "sess_desk_iso", path: "desk.ts", content: "export const desk = 2\n" },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isTrue(writeRes.ok)
      const isoCap = await bridgeMod.handleDesktopWorkspaceRequest(
        { action: "checkpoint_capture", threadId: "sess_desk_iso", turnId: "trn_iso1" },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isTrue(isoCap.ok)
      fs.writeFileSync(path.join(wtDir, "desk.ts"), "export const desk = 3\n", "utf8")
      const isoRestore = await bridgeMod.handleDesktopWorkspaceRequest(
        {
          action: "checkpoint_restore",
          threadId: "sess_desk_iso",
          turnId: "trn_iso1",
          ref: buildCheckpointRef("sess_desk_iso", "trn_iso1")
        },
        { realRoots: [realDesktopRoot], worktreeOpts: { worktreeRoot: desktopWtRoot } }
      )
      assert.isTrue(isoRestore.ok)
      assert.strictEqual(fs.readFileSync(path.join(wtDir, "desk.ts"), "utf8"), "export const desk = 2\n")

      // Verify DesktopHostHub capability constants match bridge exports
      assert.strictEqual(bridgeMod.DESKTOP_WORKSPACE_CAPABILITY, DESKTOP_WORKSPACE_CAPABILITY)
      assert.strictEqual(bridgeMod.DESKTOP_WORKSPACE_WRITE_CAPABILITY, DESKTOP_WORKSPACE_WRITE_CAPABILITY)
      assert.strictEqual(bridgeMod.DESKTOP_WORKSPACE_GIT_CAPABILITY, DESKTOP_WORKSPACE_GIT_CAPABILITY)
      assert.strictEqual(bridgeMod.DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY, DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
