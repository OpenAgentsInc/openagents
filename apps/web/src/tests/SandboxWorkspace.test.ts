import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { assert } from "vitest"
import {
  getWorkspaceDiffAtRoot,
  handleSandboxWorkspaceRequest,
  hasRawSessionPathDotSegment,
  listWorkspaceTreeAtRoot,
  readWorkspaceFileAtRoot,
  rejectRawSessionPathIfInvalid,
  resolveExistingSessionWorkspaceDir,
  SandboxWorkspaceError
} from "../sandbox/workspace.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  DESKTOP_MAX_RESPONSE_JSON_BYTES,
  DESKTOP_WORKSPACE_CAPABILITY,
  encodeDesktopWorkspaceCommand,
  isGitMetadataName,
  isValidWorkspaceSessionId,
  parseDesktopWorkspaceCommand,
  validateWorkspaceRelativePath,
  WORKSPACE_MAX_DIFF_BYTES,
  WORKSPACE_MAX_FILE_BYTES
} from "@openagentsinc/shared/workspace-core.ts"

const makeTempDir = (prefix: string): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), prefix))

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@openagents.com"
    }
  })

const initRepo = (dir: string, { commitInitial = true } = {}) => {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, ["init", "-b", "main"])
  git(dir, ["config", "user.email", "test@openagents.com"])
  git(dir, ["config", "user.name", "Test"])
  if (commitInitial) {
    fs.writeFileSync(path.join(dir, "README.md"), "# Fixture\n", "utf8")
    git(dir, ["add", "README.md"])
    git(dir, ["commit", "-m", "initial"])
  }
}

const withSandboxServer = async <A>(
  workspaceRoot: string,
  fn: (baseUrl: string) => Promise<A>
): Promise<A> => {
  const server = http.createServer((req, res) => {
    void handleSandboxWorkspaceRequest(req, res, { workspaceRoot }).then((handled) => {
      if (!handled) {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "Not found" }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === "string") {
    server.close()
    throw new Error("Failed to bind ephemeral port")
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`
  try {
    return await fn(baseUrl)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("WP-0.2 workspace-core security validators & codec", () => {
  it("validates session IDs and blocks dot/traversal variants", () => {
    assert.isTrue(isValidWorkspaceSessionId("sess_abc-123.v1"))
    assert.isTrue(isValidWorkspaceSessionId("550e8400-e29b-41d4-a716-446655440000"))
    assert.isFalse(isValidWorkspaceSessionId(""))
    assert.isFalse(isValidWorkspaceSessionId("."))
    assert.isFalse(isValidWorkspaceSessionId(".."))
    assert.isFalse(isValidWorkspaceSessionId("a..b"))
    assert.isFalse(isValidWorkspaceSessionId(".hidden"))
    assert.isFalse(isValidWorkspaceSessionId("a/b"))
    assert.isFalse(isValidWorkspaceSessionId("a\\b"))
  })

  it("blocks .git metadata variants across POSIX and NTFS spellings", () => {
    assert.isTrue(isGitMetadataName(".git"))
    assert.isTrue(isGitMetadataName(".GIT"))
    assert.isTrue(isGitMetadataName(".GIT."))
    assert.isTrue(isGitMetadataName(".git "))
    assert.isTrue(isGitMetadataName(".git::$DATA"))
    assert.isTrue(isGitMetadataName("GIT~1"))
    assert.isFalse(isGitMetadataName(".github"))
    assert.isFalse(isGitMetadataName(".gitignore"))
  })

  it("rejects traversal, encoded traversal, absolute, drive, home, backslash, NUL, and .git paths", () => {
    const cases: ReadonlyArray<readonly [string, number, string]> = [
      ["../secret.txt", 403, "path_forbidden"],
      ["../../etc/passwd", 403, "path_forbidden"],
      ["%2e%2e%2fetc%2fpasswd", 403, "path_forbidden"],
      ["..%2F..%2Fetc%2Fpasswd", 403, "path_forbidden"],
      ["/etc/passwd", 403, "path_forbidden"],
      ["//etc", 403, "path_forbidden"],
      ["C:\\Windows\\win.ini", 400, "invalid_path"],
      ["C:/Windows/win.ini", 403, "path_forbidden"],
      ["~/ssh/id_rsa", 403, "path_forbidden"],
      ["foo\\..\\bar", 400, "invalid_path"],
      ["a\\b", 400, "invalid_path"],
      ["foo\0.txt", 400, "invalid_path"],
      ["foo\nbar.txt", 400, "invalid_path"],
      [".git/config", 403, "path_forbidden"],
      ["repo/.git/HEAD", 403, "path_forbidden"],
      [".GIT./config", 403, "path_forbidden"],
      ["", 400, "invalid_path"]
    ]
    for (const [input, status, code] of cases) {
      const res = validateWorkspaceRelativePath(input, { allowEmpty: false })
      assert.isFalse(res.ok, `expected rejection for ${JSON.stringify(input)}`)
      if (!res.ok) {
        assert.strictEqual(res.status, status, `status mismatch for ${JSON.stringify(input)}`)
        assert.strictEqual(res.code, code, `code mismatch for ${JSON.stringify(input)}`)
      }
    }

    const okEmpty = validateWorkspaceRelativePath("", { allowEmpty: true })
    assert.isTrue(okEmpty.ok)
    if (okEmpty.ok) assert.strictEqual(okEmpty.path, "")

    const okPercent = validateWorkspaceRelativePath("notes/100%_done.txt", { allowEmpty: false })
    assert.isTrue(okPercent.ok)
    if (okPercent.ok) assert.strictEqual(okPercent.path, "notes/100%_done.txt")
  })

  it("encodes desktop workspace commands with shell-metacharacter-free base64url", () => {
    const cmd = encodeDesktopWorkspaceCommand({
      action: "file",
      threadId: "thread_safe_1",
      path: "$(id); `uname -a` | cat '/etc/passwd'"
    })
    assert.isTrue(cmd.startsWith("__oa_workspace__ b64:"))
    const payload = cmd.slice("__oa_workspace__ b64:".length)
    assert.match(payload, /^[A-Za-z0-9_-]+$/)
    assert.notInclude(cmd, "$")
    assert.notInclude(cmd, "`")
    assert.notInclude(cmd, ";")
    assert.notInclude(cmd, "|")

    const parsed = parseDesktopWorkspaceCommand(cmd)
    assert.isTrue(parsed.matched && parsed.ok)
    if (parsed.matched && parsed.ok) {
      assert.strictEqual(parsed.request.action, "file")
      if (parsed.request.action === "file") {
        assert.strictEqual(parsed.request.path, "$(id); `uname -a` | cat '/etc/passwd'")
      }
    }
  })
})

describe("WP-0.2 Cloud Sandbox Workspace Handlers (src/sandbox/workspace.ts)", () => {
  it("keeps unhydrated sessions passive (no mkdirSync) and returns structured unavailable/404 responses", async () => {
    const wsRoot = makeTempDir("oa-sb-passive-")
    try {
      await withSandboxServer(wsRoot, async (baseUrl) => {
        const treeRes = await fetch(`${baseUrl}/sessions/unhydrated_1/workspace/tree`)
        assert.strictEqual(treeRes.status, 200)
        assert.strictEqual(treeRes.headers.get("cache-control"), "no-store")
        const treeBody = (await treeRes.json()) as {
          entries: unknown[]
          unavailableReason?: string
          source?: string
        }
        assert.deepEqual(treeBody.entries, [])
        assert.strictEqual(treeBody.unavailableReason, "sandbox_not_hydrated")
        assert.strictEqual(treeBody.source, "cloud_sandbox")

        const diffRes = await fetch(`${baseUrl}/sessions/unhydrated_1/workspace/diff`)
        assert.strictEqual(diffRes.status, 200)
        const diffBody = (await diffRes.json()) as {
          isGitRepo: boolean
          clean: boolean
          unavailableReason?: string
        }
        assert.isFalse(diffBody.isGitRepo)
        assert.isTrue(diffBody.clean)
        assert.strictEqual(diffBody.unavailableReason, "sandbox_not_hydrated")

        const fileRes = await fetch(`${baseUrl}/sessions/unhydrated_1/workspace/file?path=README.md`)
        assert.strictEqual(fileRes.status, 404)
        const fileBody = (await fileRes.json()) as { code?: string }
        assert.strictEqual(fileBody.code, "workspace_not_ready")

        // Strictly passive: session directory MUST NOT have been created on disk
        assert.isFalse(fs.existsSync(path.join(wsRoot, "unhydrated_1")))

        // Invalid sessionId traversal rejected:
        // - WHATWG URL normalizes `/sessions/%2e%2e/workspace/tree` to `/workspace/tree` -> 404
        // - `/sessions/a..b/workspace/tree` and `/sessions/.hidden/workspace/tree` -> 400 invalid_path
        const badSidNorm = await fetch(`${baseUrl}/sessions/%2e%2e/workspace/tree`)
        assert.isTrue(badSidNorm.status === 400 || badSidNorm.status === 404)
        const badSidRawStatus = await new Promise<number>((resolve, reject) => {
          const parsedUrl = new URL(baseUrl)
          const req = http.request(
            {
              host: parsedUrl.hostname,
              port: Number(parsedUrl.port),
              method: "GET",
              path: "/sessions/%2e%2e/workspace/tree"
            },
            (res) => {
              res.resume()
              resolve(res.statusCode ?? 0)
            }
          )
          req.on("error", reject)
          req.end()
        })
        assert.isTrue(badSidRawStatus === 400 || badSidRawStatus === 404)
        const badSid2 = await fetch(`${baseUrl}/sessions/a..b/workspace/tree`)
        assert.strictEqual(badSid2.status, 400)
        const badSid3 = await fetch(`${baseUrl}/sessions/.hidden/workspace/tree`)
        assert.strictEqual(badSid3.status, 400)
      })
    } finally {
      fs.rmSync(wsRoot, { recursive: true, force: true })
    }
  })

  it("enforces full security matrix: traversal, encoding, symlinks, loops, .git symlink, untracked symlink, FIFO, binary, UTF-8 cap, multi-repo, unborn HEAD", async () => {
    const base = makeTempDir("oa-sb-sec-")
    const wsRoot = path.join(base, "workspace")
    const outsideDir = path.join(base, "outside")
    fs.mkdirSync(wsRoot, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "TOP_SECRET_OUTSIDE_TOKEN\n", "utf8")

    try {
      // Session 1: single git repo with adversarial symlinks, FIFO, binary, large UTF-8 file
      const sid1 = "sess_sec_1"
      const sess1Dir = path.join(wsRoot, sid1)
      initRepo(sess1Dir)
      fs.mkdirSync(path.join(sess1Dir, "node_modules", "pkg"), { recursive: true })
      fs.writeFileSync(path.join(sess1Dir, "node_modules", "pkg", "index.js"), "x", "utf8")
      fs.mkdirSync(path.join(sess1Dir, ".oa-trash-1"), { recursive: true })
      fs.writeFileSync(path.join(sess1Dir, "README.md"), "# Fixture Modified\nline2\n", "utf8")
      fs.writeFileSync(path.join(sess1Dir, "untracked.txt"), "hello untracked\n", "utf8")
      fs.writeFileSync(path.join(sess1Dir, "bin.dat"), Buffer.from([0x89, 0x50, 0x00, 0x01]))
      fs.writeFileSync(path.join(sess1Dir, "badutf8.dat"), Buffer.from([0xff, 0xfe, 0xfd]))

      // Huge file (> 256 KiB) with 4-byte emoji straddling exact 256 KiB cap boundary
      const prefixBytes = Buffer.alloc(WORKSPACE_MAX_FILE_BYTES - 2, 0x61) // 'a'
      const emojiBuf = Buffer.from("🚀", "utf8") // 4 bytes: 2 bytes before cap, 2 bytes after
      const tailBytes = Buffer.alloc(4096, 0x62)
      fs.writeFileSync(
        path.join(sess1Dir, "huge_utf8.txt"),
        Buffer.concat([prefixBytes, emojiBuf, tailBytes])
      )

      // Symlink escapes, intermediate symlink dir, symlink loop, symlink into .git/config, untracked symlink
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(sess1Dir, "escape.txt"))
      fs.mkdirSync(path.join(sess1Dir, "sub"), { recursive: true })
      fs.symlinkSync(outsideDir, path.join(sess1Dir, "sub", "linkdir"))
      fs.symlinkSync(path.join(sess1Dir, "loop-b"), path.join(sess1Dir, "loop-a"))
      fs.symlinkSync(path.join(sess1Dir, "loop-a"), path.join(sess1Dir, "loop-b"))
      fs.symlinkSync(path.join(sess1Dir, ".git", "config"), path.join(sess1Dir, "git-link.txt"))
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(sess1Dir, "evil_untracked.txt"))

      // Named FIFO pipe
      const fifoPath = path.join(sess1Dir, "pipe.fifo")
      execFileSync("mkfifo", [fifoPath])

      // Session 2: unborn Git HEAD (0 commits, staged + untracked)
      const sid2 = "sess_unborn"
      const sess2Dir = path.join(wsRoot, sid2)
      initRepo(sess2Dir, { commitInitial: false })
      fs.writeFileSync(path.join(sess2Dir, "staged.ts"), "export const staged = true\n", "utf8")
      git(sess2Dir, ["add", "staged.ts"])
      fs.writeFileSync(path.join(sess2Dir, "fresh.txt"), "untracked line\n", "utf8")

      // Session 3: multi-repo Cloud Sandbox layout (/workspace/<sid>/{repo-a,repo-b})
      const sid3 = "sess_multi"
      const sess3Dir = path.join(wsRoot, sid3)
      initRepo(path.join(sess3Dir, "repo-a"))
      initRepo(path.join(sess3Dir, "repo-b"))
      fs.writeFileSync(path.join(sess3Dir, "repo-a", "README.md"), "# Repo A Updated\n", "utf8")
      fs.writeFileSync(path.join(sess3Dir, "repo-a", "extra.txt"), "new untracked\n", "utf8")

      // Session 4: non-git directory
      const sid4 = "sess_plain"
      const sess4Dir = path.join(wsRoot, sid4)
      fs.mkdirSync(sess4Dir, { recursive: true })
      fs.writeFileSync(path.join(sess4Dir, "hello.txt"), "plain\n", "utf8")

      await withSandboxServer(wsRoot, async (baseUrl) => {
        // 1. Tree filtering (omits .git, node_modules, .oa-trash-*, symlinks, FIFO)
        const treeRes = await fetch(`${baseUrl}/sessions/${sid1}/workspace/tree`)
        assert.strictEqual(treeRes.status, 200)
        const tree = (await treeRes.json()) as {
          entries: ReadonlyArray<{ name: string; kind: string }>
        }
        const names = tree.entries.map((e) => e.name)
        assert.include(names, "README.md")
        assert.include(names, "sub")
        assert.notInclude(names, ".git")
        assert.notInclude(names, "node_modules")
        assert.notInclude(names, ".oa-trash-1")
        assert.notInclude(names, "escape.txt")
        assert.notInclude(names, "loop-a")
        assert.notInclude(names, "pipe.fifo")

        // 2. HTTP traversal, encoded, double-encoded, triple-encoded, absolute, .git, symlink escapes
        const checks: ReadonlyArray<readonly [string, number, string]> = [
          [`/sessions/${sid1}/workspace/tree?dir=../..`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=../../outside/secret.txt`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=%2e%2e%2f%2e%2e%2foutside%2fsecret.txt`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=%252e%252e%252foutside%252fsecret.txt`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=%25252e%25252e%25252fsecret.txt`, 404, "not_found"],
          [`/sessions/${sid1}/workspace/file?path=foo%00.txt`, 400, "invalid_path"],
          [`/sessions/${sid1}/workspace/file?path=a%5cb`, 400, "invalid_path"],
          [`/sessions/${sid1}/workspace/file?path=/etc/passwd`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/tree?dir=//etc`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=.git/config`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=.GIT./config`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=escape.txt`, 403, "symlink_escape"],
          [`/sessions/${sid1}/workspace/file?path=sub/linkdir/secret.txt`, 403, "symlink_escape"],
          [`/sessions/${sid1}/workspace/file?path=loop-a`, 403, "symlink_escape"],
          [`/sessions/${sid1}/workspace/file?path=git-link.txt`, 403, "path_forbidden"],
          [`/sessions/${sid1}/workspace/file?path=pipe.fifo`, 400, "not_a_file"],
          [`/sessions/${sid1}/workspace/file?path=bin.dat`, 415, "binary_file"],
          [`/sessions/${sid1}/workspace/file?path=badutf8.dat`, 415, "binary_file"]
        ]
        for (const [urlPath, expectedStatus, expectedCode] of checks) {
          const r = await fetch(`${baseUrl}${urlPath}`)
          const body = (await r.json()) as { code?: string; error?: string }
          assert.strictEqual(r.status, expectedStatus, `status for ${urlPath}: ${JSON.stringify(body)}`)
          assert.strictEqual(body.code, expectedCode, `code for ${urlPath}: ${JSON.stringify(body)}`)
        }

        // 3. Huge file with multi-byte UTF-8 character straddling 256 KiB cap
        const hugeRes = await fetch(`${baseUrl}/sessions/${sid1}/workspace/file?path=huge_utf8.txt`)
        assert.strictEqual(hugeRes.status, 200)
        const huge = (await hugeRes.json()) as {
          truncated: boolean
          bytes: number
          content: string
        }
        assert.isTrue(huge.truncated)
        assert.strictEqual(huge.bytes, WORKSPACE_MAX_FILE_BYTES - 2 + 4 + 4096)
        assert.strictEqual(huge.content.length, WORKSPACE_MAX_FILE_BYTES - 2)

        // 4. Diff: tracks modified + text untracked + binary untracked notice, NEVER leaks untracked symlink!
        const diff1Res = await fetch(`${baseUrl}/sessions/${sid1}/workspace/diff`)
        assert.strictEqual(diff1Res.status, 200)
        const diff1 = (await diff1Res.json()) as {
          isGitRepo: boolean
          branch: string
          clean: boolean
          rawDiff: string
          files: ReadonlyArray<{ path: string; status: string; additions: number; patch: string }>
        }
        assert.isTrue(diff1.isGitRepo)
        assert.strictEqual(diff1.branch, "main")
        assert.isFalse(diff1.clean)
        assert.notInclude(diff1.rawDiff, "TOP_SECRET_OUTSIDE_TOKEN")
        assert.isFalse(diff1.files.some((f) => f.path === "evil_untracked.txt"))
        const untrackedText = diff1.files.find((f) => f.path === "untracked.txt")
        assert.isDefined(untrackedText)
        assert.strictEqual(untrackedText!.status, "untracked")
        assert.strictEqual(untrackedText!.additions, 1)
        assert.include(untrackedText!.patch, "+hello untracked")
        const untrackedBin = diff1.files.find((f) => f.path === "bin.dat")
        assert.isDefined(untrackedBin)
        assert.include(untrackedBin!.patch, "Binary files /dev/null and b/bin.dat differ")

        // 5. Unborn HEAD
        const diff2Res = await fetch(`${baseUrl}/sessions/${sid2}/workspace/diff`)
        assert.strictEqual(diff2Res.status, 200)
        const diff2 = (await diff2Res.json()) as {
          isGitRepo: boolean
          branch: string
          files: ReadonlyArray<{ path: string; status: string; patch: string }>
        }
        assert.isTrue(diff2.isGitRepo)
        assert.strictEqual(diff2.branch, "main")
        assert.isTrue(diff2.files.some((f) => f.path === "staged.ts" && f.status === "added"))
        assert.isTrue(
          diff2.files.some(
            (f) => f.path === "fresh.txt" && f.status === "untracked" && f.patch.includes("+untracked line")
          )
        )

        // 6. Multi-repo Cloud Sandbox
        const tree3Res = await fetch(`${baseUrl}/sessions/${sid3}/workspace/tree`)
        assert.strictEqual(tree3Res.status, 200)
        const tree3 = (await tree3Res.json()) as { repos?: ReadonlyArray<string> }
        assert.deepEqual(tree3.repos, ["repo-a", "repo-b"])

        const diff3Res = await fetch(`${baseUrl}/sessions/${sid3}/workspace/diff`)
        assert.strictEqual(diff3Res.status, 200)
        const diff3 = (await diff3Res.json()) as {
          isGitRepo: boolean
          clean: boolean
          files: ReadonlyArray<{ path: string; patch: string }>
          repos?: ReadonlyArray<{ dir: string; clean: boolean }>
        }
        assert.isTrue(diff3.isGitRepo)
        assert.isFalse(diff3.clean)
        const modA = diff3.files.find((f) => f.path === "repo-a/README.md")
        assert.isDefined(modA)
        assert.include(modA!.patch, "diff --git a/repo-a/README.md b/repo-a/README.md")
        const untA = diff3.files.find((f) => f.path === "repo-a/extra.txt")
        assert.isDefined(untA)
        assert.include(untA!.patch, "+++ b/repo-a/extra.txt")
        assert.strictEqual(diff3.repos?.length, 2)

        // 7. Non-git directory
        const diff4Res = await fetch(`${baseUrl}/sessions/${sid4}/workspace/diff`)
        assert.strictEqual(diff4Res.status, 200)
        const diff4 = (await diff4Res.json()) as { isGitRepo: boolean; clean: boolean; files: unknown[] }
        assert.isFalse(diff4.isGitRepo)
        assert.isTrue(diff4.clean)
        assert.deepEqual(diff4.files, [])
      })

      // Direct passive check: resolveExistingSessionWorkspaceDir rejects equal root / bad sessionId
      let threwBad = false
      try {
        await resolveExistingSessionWorkspaceDir({ workspaceRoot: wsRoot, sessionId: ".." })
      } catch (err) {
        threwBad = err instanceof SandboxWorkspaceError && err.status === 400
      }
      assert.isTrue(threwBad)

      // Direct listTree cap at 200 entries sets truncated: true
      const manyDir = path.join(wsRoot, "sess_many")
      fs.mkdirSync(manyDir, { recursive: true })
      for (let i = 0; i < 205; i += 1) {
        fs.writeFileSync(path.join(manyDir, `file_${String(i).padStart(3, "0")}.txt`), "x", "utf8")
      }
      const capped = await listWorkspaceTreeAtRoot(manyDir, "")
      assert.strictEqual(capped.entries.length, 200)
      assert.isTrue(capped.truncated)

      // Verify direct readWorkspaceFileAtRoot and getWorkspaceDiffAtRoot work standalone
      const readRes = await readWorkspaceFileAtRoot(sess1Dir, "README.md")
      assert.strictEqual(readRes.language, "markdown")
      const directDiff = await getWorkspaceDiffAtRoot(sess1Dir)
      assert.isTrue(directDiff.isGitRepo)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})

describe("WP-0.2 Desktop Host Bridge Workspace Relay (scripts/desktop-host-bridge.mjs)", () => {
  it("keeps public/desktop-host-bridge.mjs byte-for-byte identical and advertises workspace_read capability", async () => {
    const scriptsPath = path.resolve(process.cwd(), "scripts/desktop-host-bridge.mjs")
    const shimSrc = fs.readFileSync(scriptsPath, "utf8")
    assert.isTrue(
      shimSrc.includes("../public/desktop-host-bridge.mjs") && shimSrc.split("\n").length <= 50,
      "scripts/desktop-host-bridge.mjs must be a thin shim forwarding to public/desktop-host-bridge.mjs"
    )

    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    assert.strictEqual(bridge.DESKTOP_WORKSPACE_CAPABILITY, DESKTOP_WORKSPACE_CAPABILITY)
    const collector = bridge.createHostTelemetryCollector([], 2)
    const caps = collector(0) as ReadonlyArray<string>
    assert.include(caps, "workspace_read")
  })

  it("confines reads strictly to isolated per-thread worktree, blocks escapes/symlinks/FIFO/binary, and stays within inline JSON budget", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-dt-ws-")
    const mainCheckout = path.join(base, "main-checkout")
    const otherCheckout = path.join(base, "other-checkout")
    const worktreeRoot = path.join(base, "worktrees")
    const outsideDir = path.join(base, "outside")

    try {
      initRepo(mainCheckout)
      fs.writeFileSync(path.join(mainCheckout, "MAIN_ONLY.txt"), "main secret\n", "utf8")
      initRepo(otherCheckout)
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE_SECRET\n", "utf8")

      // Isolated worktree for thread_wt_1 with a single repo subdir
      const wtRepo = path.join(worktreeRoot, "thread_wt_1", "openagents.com")
      initRepo(wtRepo)
      fs.writeFileSync(path.join(wtRepo, "README.md"), "# Worktree Edit\n", "utf8")
      fs.writeFileSync(path.join(wtRepo, "new_note.txt"), "hello worktree\n", "utf8")
      fs.writeFileSync(path.join(wtRepo, "bin.dat"), Buffer.from([0x00, 0x01, 0x02]))
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(wtRepo, "escape.txt"))
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(wtRepo, "evil_untracked.txt"))
      execFileSync("mkfifo", [path.join(wtRepo, "p.fifo")])
      // Pathological 250 KiB quotes file to exercise JSON inline budget clamp (<= 240 KiB)
      fs.writeFileSync(path.join(wtRepo, "quotes.txt"), '"'.repeat(250 * 1024), "utf8")

      // Symlink thread dir attack
      fs.symlinkSync(outsideDir, path.join(worktreeRoot, "thread_sym_attack"))

      const realRoots = [fs.realpathSync(mainCheckout), fs.realpathSync(otherCheckout)]
      const worktreeOpts = { worktreeRoot }

      // Non-workspace shell command returns null (not intercepted)
      const normalRes = await bridge.executeDesktopWorkspaceCommand("echo hi", {
        realRoots,
        worktreeOpts
      })
      assert.isNull(normalRes)

      // Priority 1: reads worktree tree, file, diff (NEVER escapes to mainCheckout!)
      const treeCmd = encodeDesktopWorkspaceCommand({ action: "tree", threadId: "thread_wt_1", dir: "" })
      const treeOut = await bridge.executeDesktopWorkspaceCommand(treeCmd, { realRoots, worktreeOpts })
      assert.isNotNull(treeOut)
      assert.strictEqual(treeOut!.exitCode, 0)
      const treeJson = JSON.parse(treeOut!.stdout) as {
        ok: true
        data: { entries: ReadonlyArray<{ name: string }>; source: string }
      }
      assert.isTrue(treeJson.ok)
      assert.strictEqual(treeJson.data.source, "desktop_host")
      assert.include(treeJson.data.entries.map((e) => e.name), "README.md")
      assert.notInclude(treeJson.data.entries.map((e) => e.name), "MAIN_ONLY.txt")
      assert.notInclude(treeJson.data.entries.map((e) => e.name), "escape.txt")

      // Diff includes worktree edit + synthetic untracked, zero secret leak from untracked symlink
      const diffCmd = encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_wt_1" })
      const diffOut = await bridge.executeDesktopWorkspaceCommand(diffCmd, { realRoots, worktreeOpts })
      const diffJson = JSON.parse(diffOut!.stdout) as {
        ok: true
        data: { isGitRepo: boolean; rawDiff: string; files: ReadonlyArray<{ path: string; patch: string }> }
      }
      assert.isTrue(diffJson.ok)
      assert.isTrue(diffJson.data.isGitRepo)
      assert.notInclude(diffJson.data.rawDiff, "OUTSIDE_SECRET")
      assert.isTrue(diffJson.data.files.some((f) => f.path === "README.md"))
      assert.isTrue(
        diffJson.data.files.some((f) => f.path === "new_note.txt" && f.patch.includes("+hello worktree"))
      )

      // Inline JSON response cap strictly <= 240 KiB even for pathological quotes file
      const quotesCmd = encodeDesktopWorkspaceCommand({
        action: "file",
        threadId: "thread_wt_1",
        path: "quotes.txt"
      })
      const quotesOut = await bridge.executeDesktopWorkspaceCommand(quotesCmd, {
        realRoots,
        worktreeOpts
      })
      assert.strictEqual(quotesOut!.exitCode, 0)
      assert.isAtMost(Buffer.byteLength(quotesOut!.stdout, "utf8"), DESKTOP_MAX_RESPONSE_JSON_BYTES + 2)
      const quotesJson = JSON.parse(quotesOut!.stdout) as { ok: true; data: { truncated: boolean } }
      assert.isTrue(quotesJson.ok)
      assert.isTrue(quotesJson.data.truncated)

      // Attack checks: symlink escape, .git, .., binary, FIFO, symlink threadDir
      const attacks: ReadonlyArray<readonly [Parameters<typeof encodeDesktopWorkspaceCommand>[0], number, string]> = [
        [{ action: "file", threadId: "thread_wt_1", path: "escape.txt" }, 403, "symlink_escape"],
        [{ action: "file", threadId: "thread_wt_1", path: ".git/config" }, 403, "path_forbidden"],
        [{ action: "file", threadId: "thread_wt_1", path: "../../main-checkout/MAIN_ONLY.txt" }, 403, "path_forbidden"],
        [{ action: "file", threadId: "thread_wt_1", path: "bin.dat" }, 415, "binary_file"],
        [{ action: "file", threadId: "thread_wt_1", path: "p.fifo" }, 400, "not_a_file"],
        [{ action: "tree", threadId: "thread_sym_attack", dir: "" }, 403, "symlink_escape"]
      ]
      for (const [req, status, code] of attacks) {
        const out = await bridge.executeDesktopWorkspaceCommand(encodeDesktopWorkspaceCommand(req), {
          realRoots,
          worktreeOpts
        })
        const json = JSON.parse(out!.stdout) as { ok: boolean; status: number; code: string }
        assert.isFalse(json.ok)
        assert.strictEqual(json.status, status)
        assert.strictEqual(json.code, code)
      }

      // Priority 2: explicit admitted cwd vs rejected outside cwd
      const p2Ok = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({
          action: "file",
          threadId: "thread_no_wt",
          path: "MAIN_ONLY.txt",
          cwd: mainCheckout
        }),
        { realRoots, worktreeOpts }
      )
      const p2OkJson = JSON.parse(p2Ok!.stdout) as { ok: boolean; data?: { content: string } }
      assert.isTrue(p2OkJson.ok)
      assert.include(p2OkJson.data!.content, "main secret")

      const p2Bad = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({
          action: "tree",
          threadId: "thread_no_wt",
          dir: "",
          cwd: outsideDir
        }),
        { realRoots, worktreeOpts }
      )
      const p2BadJson = JSON.parse(p2Bad!.stdout) as { ok: boolean; status: number; code: string }
      assert.isFalse(p2BadJson.ok)
      assert.strictEqual(p2BadJson.status, 403)
      assert.strictEqual(p2BadJson.code, "path_forbidden")

      // Priority 3: multiple roots + no worktree/cwd -> 404 workspace_not_ready; single root -> succeeds
      const p3Multi = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "tree", threadId: "thread_no_wt", dir: "" }),
        { realRoots, worktreeOpts }
      )
      const p3MultiJson = JSON.parse(p3Multi!.stdout) as { ok: boolean; status: number; code: string }
      assert.isFalse(p3MultiJson.ok)
      assert.strictEqual(p3MultiJson.status, 404)
      assert.strictEqual(p3MultiJson.code, "workspace_not_ready")

      const p3Single = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "tree", threadId: "thread_no_wt", dir: "" }),
        { realRoots: [fs.realpathSync(mainCheckout)], worktreeOpts }
      )
      const p3SingleJson = JSON.parse(p3Single!.stdout) as { ok: boolean }
      assert.isTrue(p3SingleJson.ok)

      // Priority 2 hardening: a non-worktree thread MUST NOT read a sibling thread's managed worktree
      // via req.cwd even when that sibling worktree is present in admittedWorktreeRoots!
      const realSiblingWt = fs.realpathSync(wtRepo)
      const p2SiblingWt = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({
          action: "file",
          threadId: "thread_no_wt",
          path: "README.md",
          cwd: realSiblingWt
        }),
        {
          realRoots,
          admittedWorktreeRoots: new Set([realSiblingWt]),
          worktreeOpts
        }
      )
      const p2SiblingJson = JSON.parse(p2SiblingWt!.stdout) as { ok: boolean; status: number; code: string }
      assert.isFalse(p2SiblingJson.ok)
      assert.strictEqual(p2SiblingJson.status, 403)
      assert.strictEqual(p2SiblingJson.code, "path_forbidden")
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("enforces <= 240 KiB inline JSON budget on 1,100-file diffs, deep 200-entry trees, and emoji surrogate boundaries end-to-end through DesktopHostHub", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-dt-budget-")
    const worktreeRoot = path.join(base, "worktrees")
    const manyRepo = path.join(worktreeRoot, "thread_many_files", "repo")
    const deepTreeRepo = path.join(worktreeRoot, "thread_deep_tree", "repo")
    const emojiRepo = path.join(worktreeRoot, "thread_emoji_clamp", "repo")

    try {
      // 1. 1,100 modified tracked files with ~90-char relative paths
      initRepo(manyRepo)
      const longPrefix = "packages/service-module-alpha/subcomponent-beta/generated-artifacts-layer"
      fs.mkdirSync(path.join(manyRepo, longPrefix), { recursive: true })
      for (let i = 0; i < 1100; i++) {
        const name = `item-${String(i).padStart(4, "0")}-descriptor.ts`
        fs.writeFileSync(path.join(manyRepo, longPrefix, name), `export const v = ${i}\n`, "utf8")
      }
      git(manyRepo, ["add", "."])
      git(manyRepo, ["commit", "-m", "add 1100 files"])
      for (let i = 0; i < 1100; i++) {
        const name = `item-${String(i).padStart(4, "0")}-descriptor.ts`
        fs.writeFileSync(path.join(manyRepo, longPrefix, name), `export const v = ${i + 1}\n`, "utf8")
      }

      // 2. Deep nested directory with 200 entries having long quote-containing filenames
      // (exceeds 320 KiB serialized JSON pre-clamp while staying well within macOS PATH_MAX/NAME_MAX)
      initRepo(deepTreeRepo)
      const dirQuoteSeg = (n: number) => `lvl${n}_${'"'.repeat(120)}`
      const nestedDir = path.join(dirQuoteSeg(1), dirQuoteSeg(2), dirQuoteSeg(3))
      fs.mkdirSync(path.join(deepTreeRepo, nestedDir), { recursive: true })
      const fileQuoteChunk = '"'.repeat(170)
      for (let i = 0; i < 200; i++) {
        const fname = `e_${String(i).padStart(3, "0")}_${fileQuoteChunk}.txt`
        fs.writeFileSync(path.join(deepTreeRepo, nestedDir, fname), "ok\n", "utf8")
      }

      // 3. Emoji + quotes file under WS_MAX_FILE_BYTES (160 KiB) whose JSON exceeds 240 KiB
      // so wsClampResponseToInlineBudget cuts right inside the astral-plane emoji run
      initRepo(emojiRepo)
      const emojiPayload = `${'"'.repeat(110_000)}${"🚀".repeat(10_000)}`
      fs.writeFileSync(path.join(emojiRepo, "astral.txt"), emojiPayload, "utf8")
      fs.writeFileSync(path.join(emojiRepo, "astral_odd.txt"), `a${emojiPayload}`, "utf8")

      const worktreeOpts = { worktreeRoot }
      const realMany = fs.realpathSync(manyRepo)

      // Direct bridge check: 1,100-file diff <= 240 KiB, valid JSON, truncated=true, clean=false
      const manyDiffCmd = encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_many_files" })
      const manyDiffOut = await bridge.executeDesktopWorkspaceCommand(manyDiffCmd, {
        realRoots: [realMany],
        worktreeOpts
      })
      assert.isNotNull(manyDiffOut)
      assert.strictEqual(manyDiffOut!.exitCode, 0)
      const manyDiffBytes = Buffer.byteLength(manyDiffOut!.stdout, "utf8")
      assert.isAtMost(manyDiffBytes, DESKTOP_MAX_RESPONSE_JSON_BYTES)
      const manyDiffJson = JSON.parse(manyDiffOut!.stdout) as {
        ok: boolean
        data: { isGitRepo: boolean; clean: boolean; truncated?: boolean; files: ReadonlyArray<{ path: string }> }
      }
      assert.isTrue(manyDiffJson.ok)
      assert.isTrue(manyDiffJson.data.isGitRepo)
      assert.isFalse(manyDiffJson.data.clean)
      assert.isTrue(manyDiffJson.data.truncated)
      assert.isAbove(manyDiffJson.data.files.length, 0)

      // Direct bridge check: 200-entry long/quote-name tree <= 240 KiB, valid JSON, truncated=true
      const deepTreeRel = nestedDir.split(path.sep).join("/")
      const deepTreeCmd = encodeDesktopWorkspaceCommand({
        action: "tree",
        threadId: "thread_deep_tree",
        dir: deepTreeRel
      })
      const deepTreeOut = await bridge.executeDesktopWorkspaceCommand(deepTreeCmd, {
        realRoots: [realMany],
        worktreeOpts
      })
      assert.isNotNull(deepTreeOut)
      assert.strictEqual(deepTreeOut!.exitCode, 0)
      const deepTreeBytes = Buffer.byteLength(deepTreeOut!.stdout, "utf8")
      assert.isAtMost(deepTreeBytes, DESKTOP_MAX_RESPONSE_JSON_BYTES)
      const deepTreeJson = JSON.parse(deepTreeOut!.stdout) as {
        ok: boolean
        data: { truncated?: boolean; entries: ReadonlyArray<{ name: string }> }
      }
      assert.isTrue(deepTreeJson.ok)
      assert.isTrue(deepTreeJson.data.truncated)
      assert.isAbove(deepTreeJson.data.entries.length, 0)
      assert.isBelow(deepTreeJson.data.entries.length, 200)

      // Direct bridge check: UTF-16 surrogate pair safety when file content is clamped (both even & odd alignment)
      const hasLoneSurrogate = (s: string): boolean => {
        for (let i = 0; i < s.length; i++) {
          const code = s.charCodeAt(i)
          if (code >= 0xd800 && code <= 0xdbff) {
            const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
            if (next < 0xdc00 || next > 0xdfff) return true
            i += 1
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return true
          }
        }
        return false
      }
      for (const fname of ["astral.txt", "astral_odd.txt"]) {
        const emojiCmd = encodeDesktopWorkspaceCommand({
          action: "file",
          threadId: "thread_emoji_clamp",
          path: fname
        })
        const emojiOut = await bridge.executeDesktopWorkspaceCommand(emojiCmd, {
          realRoots: [realMany],
          worktreeOpts
        })
        assert.isNotNull(emojiOut)
        assert.strictEqual(emojiOut!.exitCode, 0)
        assert.isAtMost(Buffer.byteLength(emojiOut!.stdout, "utf8"), DESKTOP_MAX_RESPONSE_JSON_BYTES)
        const emojiJson = JSON.parse(emojiOut!.stdout) as {
          ok: boolean
          data: { content: string; truncated: boolean }
        }
        assert.isTrue(emojiJson.ok)
        assert.isTrue(emojiJson.data.truncated)
        assert.isFalse(
          hasLoneSurrogate(emojiJson.data.content),
          `Clamped file content (${fname}) must contain zero lone UTF-16 surrogates`
        )
      }

      // End-to-end through DesktopHostHub.makeMemory() (submitExecResult clamps at 256 KiB -> must return 200, NOT 502!)
      const hub = DesktopHostHub.makeMemory()
      await Effect.runPromise(
        hub.registerHost("acct_budget", {
          hostId: "host_budget_1",
          label: "Budget Host",
          hostname: "budget.local",
          platform: "darwin",
          arch: "arm64",
          workspaceRoots: [realMany],
          capabilities: ["terminal", "worktree_iso", "workspace_read"]
        })
      )
      await Effect.runPromise(
        hub.issueGrant("acct_budget", "host_budget_1", {
          rights: ["terminal"],
          workspaceRoots: [realMany]
        })
      )

      const pumpOnce = () =>
        Effect.runPromise(hub.pollPendingExec("acct_budget", "host_budget_1", { waitMs: 3000 })).then(
          async (polled) => {
            if (!polled.request) return
            const outcome = await bridge.executeDesktopWorkspaceCommand(polled.request.command, {
              realRoots: [realMany],
              worktreeOpts
            })
            await Effect.runPromise(
              hub.submitExecResult("acct_budget", "host_budget_1", polled.request.requestId, {
                status: "completed",
                exitCode: outcome!.exitCode,
                signal: null,
                stdout: outcome!.stdout,
                stderr: outcome!.stderr,
                truncated: false,
                durationMs: outcome!.durationMs
              })
            )
          }
        )

      const [hubDiff] = await Promise.all([
        Effect.runPromise(
          hub.readWorkspaceDiff("acct_budget", {
            hostId: "host_budget_1",
            sessionId: "thread_many_files"
          })
        ),
        pumpOnce()
      ])
      assert.isTrue(hubDiff.isGitRepo)
      assert.isFalse(hubDiff.clean)
      assert.isTrue(hubDiff.truncated)
      assert.isAbove(hubDiff.files.length, 0)

      const [hubTree] = await Promise.all([
        Effect.runPromise(
          hub.readWorkspaceTree("acct_budget", {
            hostId: "host_budget_1",
            sessionId: "thread_deep_tree",
            dir: deepTreeRel
          })
        ),
        pumpOnce()
      ])
      assert.isTrue(hubTree.truncated)
      assert.isAbove(hubTree.entries.length, 0)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("surfaces > 2.5 MiB tracked git diffs without clean-repo false negatives, avoids U+FFFD on UTF-8 patch truncation, and captures unborn-HEAD unstaged edits on both planes", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-big-diff-")
    const worktreeRoot = path.join(base, "worktrees")
    const bigRepo = path.join(worktreeRoot, "thread_big_diff", "repo")
    const unbornRepo = path.join(worktreeRoot, "thread_unborn_edit", "repo")

    try {
      // 1. Tracked diff > 2.5 MiB + multi-byte UTF-8 lines + second modified file after huge file
      initRepo(bigRepo)
      fs.writeFileSync(path.join(bigRepo, "a_huge.txt"), "seed\n", "utf8")
      fs.writeFileSync(path.join(bigRepo, "z_second.txt"), "before\n", "utf8")
      git(bigRepo, ["add", "a_huge.txt", "z_second.txt"])
      git(bigRepo, ["commit", "-m", "seed tracked files"])

      const line = `🚀 multi-byte payload line ${"x".repeat(40)}\n`
      fs.writeFileSync(path.join(bigRepo, "a_huge.txt"), line.repeat(45_000), "utf8") // > 3 MiB
      fs.writeFileSync(path.join(bigRepo, "z_second.txt"), "after\n", "utf8")

      // Cloud Sandbox plane
      const sbDiff = await getWorkspaceDiffAtRoot(bigRepo, { source: "cloud_sandbox" })
      assert.isTrue(sbDiff.isGitRepo)
      assert.isFalse(sbDiff.clean)
      assert.isTrue(sbDiff.truncated)
      const sbHuge = sbDiff.files.find((f) => f.path === "a_huge.txt")
      const sbSecond = sbDiff.files.find((f) => f.path === "z_second.txt")
      assert.isDefined(sbHuge, "Cloud sandbox diff must include > 2.5 MiB modified file")
      assert.isDefined(sbSecond, "Cloud sandbox diff must include subsequent modified file via --numstat fallback")
      assert.isAtLeast(sbHuge!.additions, 45_000)
      assert.notInclude(sbDiff.rawDiff, "\uFFFD", "Truncated UTF-8 diff must not emit U+FFFD")
      for (const f of sbDiff.files) {
        assert.notInclude(f.patch, "\uFFFD")
      }

      // Desktop Bridge plane
      const dtBigOut = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_big_diff" }),
        { realRoots: [], worktreeOpts: { worktreeRoot } }
      )
      assert.isNotNull(dtBigOut)
      assert.strictEqual(dtBigOut!.exitCode, 0)
      assert.isAtMost(Buffer.byteLength(dtBigOut!.stdout, "utf8"), DESKTOP_MAX_RESPONSE_JSON_BYTES)
      const dtBigJson = JSON.parse(dtBigOut!.stdout) as {
        ok: boolean
        data: {
          isGitRepo: boolean
          clean: boolean
          truncated?: boolean
          rawDiff: string
          files: ReadonlyArray<{ path: string; additions: number; patch: string }>
        }
      }
      assert.isTrue(dtBigJson.ok)
      assert.isTrue(dtBigJson.data.isGitRepo)
      assert.isFalse(dtBigJson.data.clean)
      assert.isTrue(dtBigJson.data.truncated)
      assert.isTrue(dtBigJson.data.files.some((f) => f.path === "a_huge.txt" && f.additions >= 45_000))
      assert.isTrue(dtBigJson.data.files.some((f) => f.path === "z_second.txt"))
      assert.notInclude(dtBigJson.data.rawDiff, "\uFFFD")

      // 2. Unborn HEAD (0 commits): staged file edited subsequently in working tree shows both edits
      initRepo(unbornRepo, { commitInitial: false })
      fs.writeFileSync(path.join(unbornRepo, "staged.txt"), "staged v1\n", "utf8")
      git(unbornRepo, ["add", "staged.txt"])
      fs.writeFileSync(path.join(unbornRepo, "staged.txt"), "staged v1\nunstaged v2\n", "utf8")

      const sbUnborn = await getWorkspaceDiffAtRoot(unbornRepo, { source: "cloud_sandbox" })
      const sbStaged = sbUnborn.files.find((f) => f.path === "staged.txt")
      assert.isDefined(sbStaged)
      assert.include(sbStaged!.patch, "+staged v1")
      assert.include(sbStaged!.patch, "+unstaged v2")

      const dtUnbornOut = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_unborn_edit" }),
        { realRoots: [], worktreeOpts: { worktreeRoot } }
      )
      const dtUnbornJson = JSON.parse(dtUnbornOut!.stdout) as {
        ok: boolean
        data: { files: ReadonlyArray<{ path: string; patch: string }> }
      }
      assert.isTrue(dtUnbornJson.ok)
      const dtStaged = dtUnbornJson.data.files.find((f) => f.path === "staged.txt")
      assert.isDefined(dtStaged)
      assert.include(dtStaged!.patch, "+staged v1")
      assert.include(dtStaged!.patch, "+unstaged v2")
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("eliminates intermediate symlink directory existence oracle (403 vs 404) on both Cloud Sandbox and Desktop Bridge", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-sym-oracle-")
    const worktreeRoot = path.join(base, "worktrees")
    const repo = path.join(worktreeRoot, "thread_oracle", "repo")
    const outsideDir = path.join(base, "outside")

    try {
      initRepo(repo)
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "SECRET\n", "utf8")
      fs.mkdirSync(path.join(repo, "sub"), { recursive: true })
      fs.symlinkSync(outsideDir, path.join(repo, "sub", "linkdir"))
      fs.symlinkSync(path.join(outsideDir, "no_such_dir"), path.join(repo, "broken_outside_dir"))
      fs.symlinkSync(path.join("..", ".git"), path.join(repo, "sub", "gitlink"))

      const expectSandboxErr = async (rel: string, expectedStatus: number, expectedCode: string) => {
        let caught: unknown = null
        try {
          await readWorkspaceFileAtRoot(repo, rel)
        } catch (err) {
          caught = err
        }
        assert.instanceOf(caught, SandboxWorkspaceError)
        assert.strictEqual((caught as SandboxWorkspaceError).status, expectedStatus)
        assert.strictEqual((caught as SandboxWorkspaceError).code, expectedCode)
      }

      // Cloud Sandbox: existing & non-existent targets under external/broken symlink dirs ALL return 403 symlink_escape!
      await expectSandboxErr("sub/linkdir/secret.txt", 403, "symlink_escape")
      await expectSandboxErr("sub/linkdir/nonexistent_probe_xyz", 403, "symlink_escape")
      await expectSandboxErr("broken_outside_dir/anything.txt", 403, "symlink_escape")
      await expectSandboxErr("sub/gitlink/nonexistent_probe", 403, "path_forbidden")
      // Normal missing file still returns 404 not_found
      await expectSandboxErr("sub/missing_normal.txt", 404, "not_found")

      // Desktop Bridge: identical 403 behavior with zero existence oracle
      const desktopCases: ReadonlyArray<readonly [string, number, string]> = [
        ["sub/linkdir/secret.txt", 403, "symlink_escape"],
        ["sub/linkdir/nonexistent_probe_xyz", 403, "symlink_escape"],
        ["broken_outside_dir/anything.txt", 403, "symlink_escape"],
        ["sub/gitlink/nonexistent_probe", 403, "path_forbidden"],
        ["sub/missing_normal.txt", 404, "not_found"]
      ]
      for (const [rel, expectedStatus, expectedCode] of desktopCases) {
        const out = await bridge.executeDesktopWorkspaceCommand(
          encodeDesktopWorkspaceCommand({ action: "file", threadId: "thread_oracle", path: rel }),
          { realRoots: [], worktreeOpts: { worktreeRoot } }
        )
        const json = JSON.parse(out!.stdout) as { ok: boolean; status: number; code: string }
        assert.isFalse(json.ok)
        assert.strictEqual(json.status, expectedStatus, `Desktop status mismatch for ${rel}`)
        assert.strictEqual(json.code, expectedCode, `Desktop code mismatch for ${rel}`)
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("rejects raw HTTP dot-segment normalization on /sessions/* before URL parsing in handleSandboxWorkspaceRequest", async () => {
    const base = makeTempDir("oa-raw-dots-")
    const workspaceRoot = path.join(base, "workspace")
    const sess1Dir = path.join(workspaceRoot, "sess-1")
    initRepo(sess1Dir)

    const sendRawHttpGet = (
      port: number,
      rawPath: string
    ): Promise<{ readonly status: number; readonly cacheControl: string | undefined; readonly body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "GET", path: rawPath },
          (res) => {
            const chunks: Array<Buffer> = []
            res.on("data", (c: Buffer) => chunks.push(c))
            res.on("end", () => {
              resolve({
                status: res.statusCode ?? 0,
                cacheControl:
                  typeof res.headers["cache-control"] === "string"
                    ? res.headers["cache-control"]
                    : undefined,
                body: Buffer.concat(chunks).toString("utf8")
              })
            })
          }
        )
        req.on("error", reject)
        req.end()
      })

    try {
      await withSandboxServer(workspaceRoot, async (baseUrl) => {
        const port = Number(new URL(baseUrl).port)

        // Control: normal valid session works
        const okRes = await sendRawHttpGet(port, "/sessions/sess-1/workspace/file?path=README.md")
        assert.strictEqual(okRes.status, 200)

        const rawDotAttackPaths = [
          "/sessions/attacker/../sess-1/workspace/file?path=README.md",
          "/sessions/a/../b/workspace/tree",
          "/sessions/./sess-1/workspace/file?path=README.md",
          "/sessions/a/%2e%2e/sess-1/workspace/file?path=README.md",
          "/foo/../sessions/sess-1/workspace/file?path=README.md"
        ]

        for (const rawPath of rawDotAttackPaths) {
          const res = await sendRawHttpGet(port, rawPath)
          assert.strictEqual(res.status, 400, `Expected 400 for raw path ${rawPath}, got ${res.status}: ${res.body}`)
          assert.strictEqual(res.cacheControl, "no-store")
          const parsed = JSON.parse(res.body) as { code?: string; error?: string }
          assert.strictEqual(parsed.code, "invalid_path")
        }
      })
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("blocks raw TCP backslash URL-normalization bypasses and handles malformed URLs without throwing TypeError", async () => {
    const base = makeTempDir("oa-raw-backslash-")
    const workspaceRoot = path.join(base, "workspace")
    const sess1Dir = path.join(workspaceRoot, "sess-1")
    const sessDotDir = path.join(workspaceRoot, "sess.1")
    initRepo(sess1Dir)
    initRepo(sessDotDir)
    fs.writeFileSync(path.join(sess1Dir, "README.md"), "SECRET_SESS1_README\n", "utf8")
    fs.writeFileSync(path.join(sessDotDir, "README.md"), "LEGIT_SESS_DOT_1\n", "utf8")

    let uncaughtCount = 0
    const server = http.createServer((req, res) => {
      void Promise.resolve()
        .then(async () => {
          if (rejectRawSessionPathIfInvalid(req, res)) return
          const handled = await handleSandboxWorkspaceRequest(req, res, { workspaceRoot })
          if (!handled) {
            res.writeHead(404, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "Not found" }))
          }
        })
        .catch((err) => {
          uncaughtCount += 1
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: `UNCAUGHT: ${String(err)}` }))
        })
    })

    const sendRawTcp = (
      port: number,
      rawTarget: string
    ): Promise<{ readonly status: number; readonly cacheControl: string | undefined; readonly body: string }> =>
      new Promise((resolve, reject) => {
        const socket = net.connect({ host: "127.0.0.1", port }, () => {
          socket.write(
            `GET ${rawTarget} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
          )
        })
        const chunks: Array<Buffer> = []
        socket.on("data", (chunk: Buffer) => chunks.push(chunk))
        socket.on("error", reject)
        socket.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8")
          const sepIdx = raw.indexOf("\r\n\r\n")
          const head = sepIdx >= 0 ? raw.slice(0, sepIdx) : raw
          const body = sepIdx >= 0 ? raw.slice(sepIdx + 4) : ""
          const lines = head.split("\r\n")
          const statusMatch = /^HTTP\/1\.\d\s+(\d+)/.exec(lines[0] ?? "")
          const status = statusMatch ? Number(statusMatch[1]) : 0
          let cacheControl: string | undefined
          for (const line of lines.slice(1)) {
            const colon = line.indexOf(":")
            if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === "cache-control") {
              cacheControl = line.slice(colon + 1).trim()
            }
          }
          resolve({ status, cacheControl, body })
        })
      })

    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
      const addr = server.address()
      assert.isTrue(addr !== null && typeof addr !== "string")
      const port = (addr as net.AddressInfo).port

      // Legitimate session routes (including dot inside sessionId) continue to return 200
      const ok1 = await sendRawTcp(port, "/sessions/sess-1/workspace/file?path=README.md")
      assert.strictEqual(ok1.status, 200)
      assert.strictEqual(ok1.cacheControl, "no-store")
      assert.include(ok1.body, "SECRET_SESS1_README")

      const okDot = await sendRawTcp(port, "/sessions/sess.1/workspace/file?path=README.md")
      assert.strictEqual(okDot.status, 200)
      assert.strictEqual(okDot.cacheControl, "no-store")
      assert.include(okDot.body, "LEGIT_SESS_DOT_1")

      assert.isFalse(hasRawSessionPathDotSegment("/sessions/sess-1/workspace/file?path=README.md"))
      assert.isFalse(hasRawSessionPathDotSegment("/sessions/sess.1/workspace/file?path=README.md"))
      assert.isFalse(hasRawSessionPathDotSegment("/health"))
      assert.isFalse(hasRawSessionPathDotSegment("/local/desktop/hosts"))

      const backslashAttackTargets = [
        "/sessions\\attacker\\..\\sess-1/workspace/file?path=README.md",
        "/foo\\..\\sessions/sess-1/workspace/file?path=README.md",
        "/foo\\%2e%2e\\sessions/sess-1/workspace/file?path=README.md",
        "/sessions\\attacker\\..\\sess-1\\workspace\\file?path=README.md",
        "//evil/sessions\\attacker\\..\\sess-1/workspace/file?path=README.md",
        "/foo/..\\sessions/sess-1/workspace/file?path=README.md"
      ]

      for (const target of backslashAttackTargets) {
        assert.isTrue(
          hasRawSessionPathDotSegment(target),
          `Expected hasRawSessionPathDotSegment to flag ${target}`
        )
        const res = await sendRawTcp(port, target)
        assert.strictEqual(res.status, 400, `Expected 400 for ${target}, got ${res.status}: ${res.body}`)
        assert.strictEqual(res.cacheControl, "no-store")
        const parsed = JSON.parse(res.body) as { code?: string }
        assert.strictEqual(parsed.code, "invalid_path")
        assert.notInclude(res.body, "SECRET_SESS1_README")
      }

      // Malformed URL target must return 400 invalid_path with 0 uncaught exceptions
      const malformedRes = await sendRawTcp(port, "//[/sessions/sess-1/workspace/tree")
      assert.strictEqual(malformedRes.status, 400, `Expected 400 for malformed URL, got ${malformedRes.body}`)
      assert.strictEqual(malformedRes.cacheControl, "no-store")
      const malformedJson = JSON.parse(malformedRes.body) as { code?: string }
      assert.strictEqual(malformedJson.code, "invalid_path")
      assert.strictEqual(uncaughtCount, 0)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("eliminates <symlink>/.. lexical-collapse existence oracle on both Cloud Sandbox and Desktop Bridge", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-sym-collapse-")
    const worktreeRoot = path.join(base, "worktrees")
    const repo = path.join(worktreeRoot, "thread_collapse", "repo")
    const outsideDir = path.join(worktreeRoot, "thread_collapse", "outside_dir")

    try {
      initRepo(repo)
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE_SECRET\n", "utf8")
      fs.mkdirSync(path.join(repo, "deep", "sub"), { recursive: true })
      fs.mkdirSync(path.join(repo, "sub"), { recursive: true })

      // Valid internal symlinks pointing up to workspace root
      fs.symlinkSync("../..", path.join(repo, "deep", "sub", "shortcut"))
      fs.symlinkSync("..", path.join(repo, "sub", "up"))

      // Lexical-collapse attack symlinks: `shortcut/..` escapes repo in POSIX, even though lexical resolve stays inside
      fs.symlinkSync("shortcut/../outside_dir/secret.txt", path.join(repo, "deep", "sub", "probe_exists"))
      fs.symlinkSync("shortcut/../outside_dir/nonexistent_xyz", path.join(repo, "deep", "sub", "probe_missing"))
      fs.symlinkSync("shortcut/../outside_dir", path.join(repo, "deep", "sub", "probe_dir_exists"))
      fs.symlinkSync("shortcut/../outside_nonexistent_dir", path.join(repo, "deep", "sub", "probe_dir_missing"))
      fs.symlinkSync("deep/sub/shortcut/../outside_dir/secret.txt", path.join(repo, "alias_exists"))
      fs.symlinkSync("deep/sub/shortcut/../outside_dir/nonexistent_xyz", path.join(repo, "alias_missing"))
      fs.symlinkSync("up/../outside_dir/secret.txt", path.join(repo, "sub", "esc_exists"))
      fs.symlinkSync("up/../outside_dir/nonexistent_xyz", path.join(repo, "sub", "esc_missing"))
      fs.symlinkSync("up/.git", path.join(repo, "sub", "up_git"))
      fs.symlinkSync("loopB", path.join(repo, "loopA"))
      fs.symlinkSync("loopA", path.join(repo, "loopB"))

      const cases: ReadonlyArray<readonly [string, number, string]> = [
        ["deep/sub/probe_exists", 403, "symlink_escape"],
        ["deep/sub/probe_missing", 403, "symlink_escape"],
        ["deep/sub/probe_dir_exists/nonexistent_xyz", 403, "symlink_escape"],
        ["deep/sub/probe_dir_missing/anything.txt", 403, "symlink_escape"],
        ["alias_exists", 403, "symlink_escape"],
        ["alias_missing", 403, "symlink_escape"],
        ["sub/esc_exists", 403, "symlink_escape"],
        ["sub/esc_missing", 403, "symlink_escape"],
        ["loopA", 403, "symlink_escape"],
        ["loopA/anything.txt", 403, "symlink_escape"],
        ["sub/up_git/nonexistent_file", 403, "path_forbidden"],
        // Legitimate missing files strictly inside workspace still return 404 not_found
        ["deep/sub/does_not_exist.txt", 404, "not_found"],
        ["deep/sub/shortcut/does_not_exist.txt", 404, "not_found"]
      ]

      for (const [rel, expectedStatus, expectedCode] of cases) {
        // Cloud Sandbox
        let caught: unknown = null
        try {
          await readWorkspaceFileAtRoot(repo, rel)
        } catch (err) {
          caught = err
        }
        assert.instanceOf(caught, SandboxWorkspaceError, `Cloud sandbox expected error for ${rel}`)
        assert.strictEqual(
          (caught as SandboxWorkspaceError).status,
          expectedStatus,
          `Cloud sandbox status mismatch for ${rel}`
        )
        assert.strictEqual(
          (caught as SandboxWorkspaceError).code,
          expectedCode,
          `Cloud sandbox code mismatch for ${rel}`
        )

        // Desktop Bridge
        const out = await bridge.executeDesktopWorkspaceCommand(
          encodeDesktopWorkspaceCommand({ action: "file", threadId: "thread_collapse", path: rel }),
          { realRoots: [], worktreeOpts: { worktreeRoot } }
        )
        const json = JSON.parse(out!.stdout) as { ok: boolean; status: number; code: string }
        assert.isFalse(json.ok, `Desktop bridge expected error for ${rel}`)
        assert.strictEqual(json.status, expectedStatus, `Desktop bridge status mismatch for ${rel}`)
        assert.strictEqual(json.code, expectedCode, `Desktop bridge code mismatch for ${rel}`)
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })

  it("drops phantom mid-header truncated file paths when streaming git diff overflows at 576 KiB (Cloud) or 512 KiB (Desktop)", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridge = await import("../../scripts/desktop-host-bridge.mjs")
    const base = makeTempDir("oa-mid-header-")
    const worktreeRoot = path.join(base, "worktrees")
    const cloudCap = Math.max(WORKSPACE_MAX_DIFF_BYTES + 64 * 1024, 512 * 1024) // 576 KiB
    const desktopCap = 512 * 1024 // Math.max(192 KiB + 64 KiB, 512 KiB)

    const buildAlignedRepo = (
      repoDir: string,
      longFileName: string,
      targetCap: number,
      cutSuffix: string
    ) => {
      initRepo(repoDir)
      fs.writeFileSync(path.join(repoDir, "00_pad.txt"), "seed\n", "utf8")
      fs.writeFileSync(path.join(repoDir, longFileName), "old line\n", "utf8")
      fs.writeFileSync(path.join(repoDir, "zzz_tail.txt"), "tail old\n", "utf8")
      git(repoDir, ["add", "00_pad.txt", longFileName, "zzz_tail.txt"])
      git(repoDir, ["commit", "-m", "seed 3 files"])

      fs.writeFileSync(path.join(repoDir, longFileName), "new line\n", "utf8")
      fs.writeFileSync(path.join(repoDir, "zzz_tail.txt"), "tail new\n", "utf8")

      // Measure file 2's header up to the exact desired cut suffix
      const file2Diff = git(repoDir, [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.suppressBlankEmpty=false",
        "-c",
        "core.fsmonitor=false",
        "diff",
        "--find-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--submodule=short",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "HEAD",
        "--",
        longFileName
      ])
      const suffixPos = file2Diff.indexOf(cutSuffix)
      assert.isAbove(suffixPos, -1, `Expected ${cutSuffix} in file2 diff header`)
      const file2PrefixBytes = Buffer.byteLength(
        file2Diff.slice(0, suffixPos + cutSuffix.length),
        "utf8"
      )
      const desiredFile1Bytes = targetCap - file2PrefixBytes

      // Binary/iterative exact calibration of 00_pad.txt so file1DiffBytes === desiredFile1Bytes
      const lineBody = "A".repeat(98) + "\n" // 99 bytes (+ "+" prefix = 100 bytes per added line)
      let approxLines = Math.max(1, Math.floor((desiredFile1Bytes - 200) / 100))
      let extraBytes = 0
      for (let iter = 0; iter < 5; iter++) {
        const content = lineBody.repeat(approxLines) + "B".repeat(Math.max(0, extraBytes)) + "\n"
        fs.writeFileSync(path.join(repoDir, "00_pad.txt"), content, "utf8")
        const file1Diff = git(repoDir, [
          "-c",
          "core.quotepath=false",
          "-c",
          "diff.suppressBlankEmpty=false",
          "-c",
          "core.fsmonitor=false",
          "diff",
          "--find-renames",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--submodule=short",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "HEAD",
          "--",
          "00_pad.txt"
        ])
        const actual = Buffer.byteLength(file1Diff, "utf8")
        const delta = desiredFile1Bytes - actual
        if (delta === 0) break
        if (extraBytes + delta >= 0) {
          extraBytes += delta
        } else {
          approxLines = Math.max(1, approxLines - Math.ceil(Math.abs(delta) / 100) - 1)
          extraBytes = 0
        }
      }

      // Prove exact alignment at targetCap
      const fullDiff = git(repoDir, [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.suppressBlankEmpty=false",
        "-c",
        "core.fsmonitor=false",
        "diff",
        "--find-renames",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--submodule=short",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "HEAD",
        "--"
      ])
      const sliced = Buffer.from(fullDiff, "utf8").subarray(0, targetCap).toString("utf8")
      assert.isTrue(
        sliced.endsWith(cutSuffix),
        `Expected ${targetCap}-byte slice to end with ${JSON.stringify(cutSuffix)}, got tail ${JSON.stringify(sliced.slice(-60))}`
      )
    }

    try {
      const longDiffGit = "zz_very_long_component_filename_for_truncation_boundary_attack.ts"
      const longPlusPlus = "zz_very_long_component_filename_for_plusplus_boundary_attack.ts"

      // 1. Cloud Sandbox (576 KiB): mid `diff --git` and mid `+++ b/`
      const cloudDiffGitRepo = path.join(base, "cloud-diff-git")
      buildAlignedRepo(cloudDiffGitRepo, longDiffGit, cloudCap, " b/zz_very_long_c")
      const sb1 = await getWorkspaceDiffAtRoot(cloudDiffGitRepo, { source: "cloud_sandbox" })
      assert.isTrue(sb1.isGitRepo)
      assert.isFalse(sb1.clean)
      assert.isTrue(sb1.truncated)
      assert.deepStrictEqual(
        sb1.files.map((f) => f.path),
        ["00_pad.txt", longDiffGit, "zzz_tail.txt"]
      )
      assert.strictEqual(sb1.repos?.[0]?.fileCount, 3)

      const cloudPlusRepo = path.join(base, "cloud-plus-plus")
      buildAlignedRepo(cloudPlusRepo, longPlusPlus, cloudCap, "\n+++ b/zz_very_long_c")
      const sb2 = await getWorkspaceDiffAtRoot(cloudPlusRepo, { source: "cloud_sandbox" })
      assert.isTrue(sb2.isGitRepo)
      assert.isFalse(sb2.clean)
      assert.isTrue(sb2.truncated)
      assert.deepStrictEqual(
        sb2.files.map((f) => f.path),
        ["00_pad.txt", longPlusPlus, "zzz_tail.txt"]
      )
      assert.strictEqual(sb2.repos?.[0]?.fileCount, 3)

      // 2. Desktop Bridge (512 KiB): mid `diff --git` and mid `+++ b/`
      const dtDiffGitRepo = path.join(worktreeRoot, "thread_mid_diffgit", "repo")
      buildAlignedRepo(dtDiffGitRepo, longDiffGit, desktopCap, " b/zz_very_long_c")
      const dt1Out = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_mid_diffgit" }),
        { realRoots: [], worktreeOpts: { worktreeRoot } }
      )
      assert.isNotNull(dt1Out)
      assert.strictEqual(dt1Out!.exitCode, 0)
      assert.isAtMost(Buffer.byteLength(dt1Out!.stdout, "utf8"), DESKTOP_MAX_RESPONSE_JSON_BYTES)
      const dt1 = JSON.parse(dt1Out!.stdout) as {
        ok: boolean
        data: {
          isGitRepo: boolean
          clean: boolean
          truncated?: boolean
          files: ReadonlyArray<{ path: string }>
          repos: ReadonlyArray<{ fileCount: number }>
        }
      }
      assert.isTrue(dt1.ok)
      assert.isTrue(dt1.data.isGitRepo)
      assert.isFalse(dt1.data.clean)
      assert.isTrue(dt1.data.truncated)
      assert.deepStrictEqual(
        dt1.data.files.map((f) => f.path),
        ["00_pad.txt", longDiffGit, "zzz_tail.txt"]
      )
      assert.strictEqual(dt1.data.repos[0]?.fileCount, 3)

      const dtPlusRepo = path.join(worktreeRoot, "thread_mid_plusplus", "repo")
      buildAlignedRepo(dtPlusRepo, longPlusPlus, desktopCap, "\n+++ b/zz_very_long_c")
      const dt2Out = await bridge.executeDesktopWorkspaceCommand(
        encodeDesktopWorkspaceCommand({ action: "diff", threadId: "thread_mid_plusplus" }),
        { realRoots: [], worktreeOpts: { worktreeRoot } }
      )
      assert.isNotNull(dt2Out)
      assert.strictEqual(dt2Out!.exitCode, 0)
      assert.isAtMost(Buffer.byteLength(dt2Out!.stdout, "utf8"), DESKTOP_MAX_RESPONSE_JSON_BYTES)
      const dt2 = JSON.parse(dt2Out!.stdout) as {
        ok: boolean
        data: {
          isGitRepo: boolean
          clean: boolean
          truncated?: boolean
          files: ReadonlyArray<{ path: string }>
          repos: ReadonlyArray<{ fileCount: number }>
        }
      }
      assert.isTrue(dt2.ok)
      assert.isTrue(dt2.data.isGitRepo)
      assert.isFalse(dt2.data.clean)
      assert.isTrue(dt2.data.truncated)
      assert.deepStrictEqual(
        dt2.data.files.map((f) => f.path),
        ["00_pad.txt", longPlusPlus, "zzz_tail.txt"]
      )
      assert.strictEqual(dt2.data.repos[0]?.fileCount, 3)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  })
})
