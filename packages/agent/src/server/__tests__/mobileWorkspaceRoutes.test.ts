import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it } from "vitest"
import { ServerFetch } from "../fetch.ts"

async function makeTestServer(options: {
  readonly token: string
  readonly defaultDirectory: string
}): Promise<{
  readonly fetch: (req: Request) => Promise<Response>
  readonly dispose: () => Promise<void>
}> {
  const scope = Effect.runSync(Scope.make())
  const stateTemp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-pair-test-"))
  const built = await Effect.runPromise(
    ServerFetch.makeWithContext({
      token: options.token,
      defaultDirectory: options.defaultDirectory,
      externalCatalogRoots: [
        {
          harness: "psionic-code",
          dir: path.join(stateTemp, "empty-catalog"),
          maxDepth: 1
        }
      ],
      pairingStateDir: path.join(stateTemp, "pair")
    }).pipe(Effect.provideService(Scope.Scope, scope))
  )
  return {
    fetch: (req) => Promise.resolve(built.handler(req)),
    dispose: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(stateTemp, { recursive: true, force: true })
    }
  }
}

function initTempGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@openagents.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@openagents.com"
  }
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, env, stdio: "ignore" })
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(path.join(dir, "src/app.ts"), "export const version = 1\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir, env, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, env, stdio: "ignore" })
  return fs.realpathSync(dir)
}

describe("mobileWorkspaceRoutes (#15039)", () => {
  const cleanupDirs: Array<string> = []
  const prevWtRoot = process.env["PSIONIC_WORKTREE_ROOT"]

  afterEach(() => {
    if (prevWtRoot === undefined) {
      delete process.env["PSIONIC_WORKTREE_ROOT"]
    } else {
      process.env["PSIONIC_WORKTREE_ROOT"] = prevWtRoot
    }
    for (const dir of cleanupDirs.splice(0, cleanupDirs.length)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("lists recent workspaces, spawns isolated git worktrees, and rejects outside-root or flag-injected worktree requests", async () => {
    const repoDir = initTempGitRepo("oa-mob-ws-repo-")
    const foreignRepoDir = initTempGitRepo("oa-mob-ws-foreign-")
    const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mob-wt-root-"))
    cleanupDirs.push(repoDir, foreignRepoDir, wtRoot)
    process.env["PSIONIC_WORKTREE_ROOT"] = wtRoot

    const server = await makeTestServer({
      token: "sec_15039_ws",
      defaultDirectory: repoDir
    })
    const authHeaders = {
      authorization: "Bearer sec_15039_ws",
      "content-type": "application/json"
    }

    try {
      const recentRes1 = await server.fetch(
        new Request("http://127.0.0.1/api/workspace/recent?limit=10", {
          headers: authHeaders
        })
      )
      expect(recentRes1.status).toBe(200)
      const recent1 = (await recentRes1.json()) as {
        defaultCwd: string
        workspaces: Array<{ path: string; name: string; branch?: string; isWorktree: boolean }>
      }
      expect(recent1.defaultCwd).toBe(repoDir)
      expect(recent1.workspaces.some((w) => w.path === repoDir && w.branch === "main")).toBe(true)

      // Foreign repo outside known roots must be rejected with 403
      const foreignRes = await server.fetch(
        new Request("http://127.0.0.1/api/workspace/worktree", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ repoPath: foreignRepoDir, name: "escape" })
        })
      )
      expect(foreignRes.status).toBe(403)

      // Leading-dash baseRef flag injection must be rejected with 400
      const flagInjectRes = await server.fetch(
        new Request("http://127.0.0.1/api/workspace/worktree", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ repoPath: repoDir, baseRef: "--upload-pack=evil" })
        })
      )
      expect(flagInjectRes.status).toBe(400)

      // Valid isolated worktree creation
      const wtRes = await server.fetch(
        new Request("http://127.0.0.1/api/workspace/worktree", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ repoPath: repoDir, name: "mobile-feat" })
        })
      )
      expect(wtRes.status).toBe(200)
      const wtJson = (await wtRes.json()) as {
        cwd: string
        branch: string
        repoRoot: string
      }
      expect(wtJson.repoRoot).toBe(repoDir)
      expect(wtJson.branch.startsWith("psi/mobile-feat-")).toBe(true)
      expect(fs.existsSync(path.join(wtJson.cwd, "src/app.ts"))).toBe(true)

      const recentRes2 = await server.fetch(
        new Request("http://127.0.0.1/api/workspace/recent?limit=10", {
          headers: authHeaders
        })
      )
      const recent2 = (await recentRes2.json()) as {
        workspaces: Array<{ path: string; branch?: string; isWorktree: boolean }>
      }
      expect(
        recent2.workspaces.some(
          (w) => w.path === wtJson.cwd && w.isWorktree && w.branch === wtJson.branch
        )
      ).toBe(true)
    } finally {
      await server.dispose()
    }
  })

  it("enforces fs.realpathSync confinement (403 on .., absolute, file/dir/dangling symlinks) and 415 on binary NUL blobs", async () => {
    const repoDir = initTempGitRepo("oa-mob-fs-confine-")
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mob-outside-"))
    cleanupDirs.push(repoDir, outsideDir)

    const outsideSecret = path.join(outsideDir, "secret.txt")
    fs.writeFileSync(outsideSecret, "TOP_SECRET_TOKEN=nope\n", "utf8")

    // Symlink escapes inside workspace
    fs.symlinkSync(outsideSecret, path.join(repoDir, "escape-file-link.txt"))
    fs.symlinkSync(outsideDir, path.join(repoDir, "escape-dir-link"))
    fs.symlinkSync(
      path.join(outsideDir, "nonexistent-outside.txt"),
      path.join(repoDir, "dangling-outside-link.txt")
    )
    // Legitimate intra-workspace symlink
    fs.symlinkSync(path.join(repoDir, "src/app.ts"), path.join(repoDir, "internal-link.ts"))
    // Binary NUL file
    fs.writeFileSync(
      path.join(repoDir, "src/logo.bin"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a])
    )

    const server = await makeTestServer({
      token: "sec_15039_fs",
      defaultDirectory: repoDir
    })
    const authHeaders = {
      authorization: "Bearer sec_15039_fs",
      "content-type": "application/json"
    }

    try {
      const createRes = await server.fetch(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ cwd: repoDir, title: "FS Confinement" })
        })
      )
      expect(createRes.status).toBe(200)
      const session = (await createRes.json()) as { id: string }

      // 1. Relative '..' escape -> 403
      for (const badPath of [
        "../outside",
        "../../etc/hosts",
        outsideSecret,
        "escape-file-link.txt",
        "escape-dir-link/secret.txt",
        "escape-dir-link/missing.txt",
        "dangling-outside-link.txt"
      ]) {
        const readEscape = await server.fetch(
          new Request(
            `http://127.0.0.1/api/session/${session.id}/fs/read?path=${encodeURIComponent(badPath)}`,
            { headers: authHeaders }
          )
        )
        expect(readEscape.status, `Expected 403 for read path=${badPath}`).toBe(403)
      }

      const listEscapeDir = await server.fetch(
        new Request(
          `http://127.0.0.1/api/session/${session.id}/fs/list?path=${encodeURIComponent("escape-dir-link")}`,
          { headers: authHeaders }
        )
      )
      expect(listEscapeDir.status).toBe(403)

      // 2. Legitimate directory listing + recursive listing omits outside symlinks
      const listRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/fs/list?recursive=true`, {
          headers: authHeaders
        })
      )
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as {
        entries: Array<{ name: string; path: string; kind: string }>
        files: Array<string>
      }
      expect(listJson.entries.some((e) => e.name === "src" && e.kind === "dir")).toBe(true)
      expect(listJson.entries.some((e) => e.name === "escape-file-link.txt")).toBe(false)
      expect(listJson.entries.some((e) => e.name === "escape-dir-link")).toBe(false)
      expect(listJson.files).toContain("src/app.ts")
      expect(listJson.files).not.toContain("escape-file-link.txt")

      // 3. Intra-workspace symlink & truncated read succeed
      const internalRead = await server.fetch(
        new Request(
          `http://127.0.0.1/api/session/${session.id}/fs/read?path=internal-link.ts&maxBytes=12`,
          { headers: authHeaders }
        )
      )
      expect(internalRead.status).toBe(200)
      const internalJson = (await internalRead.json()) as {
        path: string
        content: string
        byteLength: number
        truncated: boolean
      }
      expect(internalJson.path).toBe("src/app.ts")
      expect(internalJson.content).toBe("export const")
      expect(internalJson.byteLength).toBe(12)
      expect(internalJson.truncated).toBe(true)

      // 4. Binary NUL file rejected with 415
      const binRead = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/fs/read?path=src%2Flogo.bin`, {
          headers: authHeaders
        })
      )
      expect(binRead.status).toBe(415)
    } finally {
      await server.dispose()
    }
  })

  it("serves git status and scoped PTY execution while blocking PTY in plan mode", async () => {
    const repoDir = initTempGitRepo("oa-mob-git-pty-")
    cleanupDirs.push(repoDir)

    fs.writeFileSync(path.join(repoDir, "src/app.ts"), "export const version = 2\n", "utf8")
    fs.writeFileSync(path.join(repoDir, "src/new.ts"), "export const added = true\n", "utf8")

    const server = await makeTestServer({
      token: "sec_15039_pty",
      defaultDirectory: repoDir
    })
    const authHeaders = {
      authorization: "Bearer sec_15039_pty",
      "content-type": "application/json"
    }

    try {
      const createRes = await server.fetch(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ cwd: repoDir, permissionMode: "ask" })
        })
      )
      const session = (await createRes.json()) as { id: string }

      // Git status
      const gitRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/git/status`, {
          headers: authHeaders
        })
      )
      expect(gitRes.status).toBe(200)
      const gitJson = (await gitRes.json()) as {
        isRepo: boolean
        branch: string
        entries: Array<{ path: string; indexStatus: string; worktreeStatus: string }>
      }
      expect(gitJson.isRepo).toBe(true)
      expect(gitJson.branch).toBe("main")
      expect(
        gitJson.entries.some((e) => e.path === "src/app.ts" && e.worktreeStatus === "M")
      ).toBe(true)
      expect(
        gitJson.entries.some((e) => e.path === "src/new.ts" && e.worktreeStatus === "?")
      ).toBe(true)

      // Scoped PTY command execution + incremental offset replay
      const ptyPost = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/pty`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ command: "printf 'pty-check-ok\\n'", timeoutMs: 5000 })
        })
      )
      expect(ptyPost.status).toBe(200)
      const ptyPostJson = (await ptyPost.json()) as {
        output: string
        nextOffset: number
        exitCode: number
        running: boolean
      }
      expect(ptyPostJson.exitCode).toBe(0)
      expect(ptyPostJson.running).toBe(false)
      expect(ptyPostJson.output).toContain("pty-check-ok")
      expect(ptyPostJson.nextOffset).toBeGreaterThan(0)

      const ptyGetAll = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/pty?after=0`, {
          headers: authHeaders
        })
      )
      const ptyAllJson = (await ptyGetAll.json()) as { output: string; nextOffset: number }
      expect(ptyAllJson.output).toContain("pty-check-ok")

      const ptyGetTail = await server.fetch(
        new Request(
          `http://127.0.0.1/api/session/${session.id}/pty?after=${ptyAllJson.nextOffset}`,
          { headers: authHeaders }
        )
      )
      const ptyTailJson = (await ptyGetTail.json()) as { output: string }
      expect(ptyTailJson.output).toBe("")

      // Switch session to plan mode -> PTY POST must return 403
      const cfgRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/config`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ permissionMode: "plan" })
        })
      )
      expect(cfgRes.status).toBe(200)

      const ptyBlocked = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/pty`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ command: "echo should-not-run" })
        })
      )
      expect(ptyBlocked.status).toBe(403)
    } finally {
      await server.dispose()
    }
  })

  it("blocks 2-hop dangling symlinks with 403, rejects malformed %E0%A4%A URI segments with 400, and serves pre-auth /api/health Ed25519 host proofs", async () => {
    const repoDir = initTempGitRepo("oa-mob-dangling-hop-")
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mob-outside-dangling-"))
    cleanupDirs.push(repoDir, outsideDir)

    fs.mkdirSync(path.join(repoDir, "sub"), { recursive: true })
    // 2-hop dangling symlink escaping workspace root -> must return 403 (never 404 oracle!)
    fs.symlinkSync(
      path.join("..", "..", path.basename(outsideDir), "missing-secret.txt"),
      path.join(repoDir, "sub", "dangling2")
    )
    fs.symlinkSync(path.join("sub", "dangling2"), path.join(repoDir, "dangling1"))
    // Benign in-workspace dangling symlink -> returns 404
    fs.symlinkSync(path.join("sub", "missing-inside.txt"), path.join(repoDir, "dangling_inside"))
    // Symlink cycle -> returns 403
    fs.symlinkSync("cycle_b", path.join(repoDir, "cycle_a"))
    fs.symlinkSync("cycle_a", path.join(repoDir, "cycle_b"))

    const server = await makeTestServer({
      token: "sec_repair_hop",
      defaultDirectory: repoDir
    })
    const authHeaders = {
      authorization: "Bearer sec_repair_hop",
      "content-type": "application/json"
    }

    try {
      const createRes = await server.fetch(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ cwd: repoDir })
        })
      )
      const session = (await createRes.json()) as { id: string }

      const twoHopRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/fs/read?path=dangling1`, {
          headers: authHeaders
        })
      )
      expect(twoHopRes.status).toBe(403)

      const cycleRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/fs/read?path=cycle_a`, {
          headers: authHeaders
        })
      )
      expect(cycleRes.status).toBe(403)

      const insideMissingRes = await server.fetch(
        new Request(`http://127.0.0.1/api/session/${session.id}/fs/read?path=dangling_inside`, {
          headers: authHeaders
        })
      )
      expect(insideMissingRes.status).toBe(404)

      // Malformed percent-encoded URI segments must return 400 (never unhandled 500 URIError)
      for (const badPath of [
        "/api/session/%E0%A4%A/fs/list",
        "/api/session/%E0%A4%A/diff",
        "/api/session/%E0%A4%A/upload",
        "/api/session/%E0%A4%A/file?ticket=psf1.test",
        "/api/catalog/session/%E0%A4%A"
      ]) {
        const badRes = await server.fetch(
          new Request(`http://127.0.0.1${badPath}`, { headers: authHeaders })
        )
        expect(badRes.status).toBe(400)
      }
      const badConnect = await server.fetch(new Request("http://127.0.0.1/auth/connect/%E0%A4%A"))
      expect(badConnect.status).toBe(400)

      // Bare unauthenticated GET /api/health remains protected (401)
      const bareHealth = await server.fetch(new Request("http://127.0.0.1/api/health"))
      expect(bareHealth.status).toBe(401)

      // Pre-auth GET /api/health with X-Psionic-Challenge (and zero Authorization header) returns Ed25519 proof
      const challenge = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
      const challengeHealth = await server.fetch(
        new Request("http://127.0.0.1/api/health", {
          headers: { "X-Psionic-Challenge": challenge }
        })
      )
      expect(challengeHealth.status).toBe(200)
      const healthBody = (await challengeHealth.json()) as { ok: boolean; id: string }
      expect(healthBody.ok).toBe(true)
      expect(healthBody.id.length).toBeGreaterThan(0)
      const proofHeader = challengeHealth.headers.get("X-Psionic-Host-Proof") ?? ""
      const pubKeyB64Url = challengeHealth.headers.get("X-Psionic-Host-Key") ?? ""
      expect(proofHeader.length).toBeGreaterThan(0)
      expect(pubKeyB64Url.length).toBeGreaterThan(0)
      const [tsSec, echoedChallenge, sigB64Url] = proofHeader.split(".")
      expect(echoedChallenge).toBe(challenge)
      const pubKeyDer = Buffer.from(pubKeyB64Url, "base64url")
      const sigBytes = Buffer.from(sigB64Url ?? "", "base64url")
      const msgBytes = Buffer.from(
        `psionic-host-proof-v1:${healthBody.id}:${tsSec}:${challenge}`,
        "utf8"
      )
      const verified = crypto.verify(
        null,
        msgBytes,
        crypto.createPublicKey({ key: pubKeyDer, format: "der", type: "spki" }),
        sigBytes
      )
      expect(verified).toBe(true)
    } finally {
      await server.dispose()
    }
  })
})
