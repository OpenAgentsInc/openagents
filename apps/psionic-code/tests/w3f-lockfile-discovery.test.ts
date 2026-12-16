import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  detectTerminalIdeHint,
  discoverIdeCompanions,
  isProcessAlive,
  isStrictLoopbackIdeUrl,
  matchWorkspaceFolders,
  normalizeIdeKind,
  resolveIdeLockfileDirectories,
  selectPreferredIdeCompanion
} from "../src/ide/lockfileDiscovery.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-w3f-lock-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeLockfile(dir: string, filename: string, payload: unknown): string {
  fs.mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, filename)
  const content = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2)
  fs.writeFileSync(filePath, content, "utf8")
  return filePath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 3F — IDE Lockfile Discovery", () => {
  it("normalizes IDE kinds across VS Code, Cursor, JetBrains, Antigravity, Windsurf, Zed, and OpenAgents", () => {
    expect(normalizeIdeKind("Visual Studio Code")).toBe("vscode")
    expect(normalizeIdeKind("VS Code Insiders")).toBe("vscode")
    expect(normalizeIdeKind("Cursor")).toBe("cursor")
    expect(normalizeIdeKind("IntelliJ IDEA 2026.1")).toBe("jetbrains")
    expect(normalizeIdeKind("WebStorm")).toBe("jetbrains")
    expect(normalizeIdeKind("PyCharm Professional")).toBe("jetbrains")
    expect(normalizeIdeKind("Antigravity")).toBe("antigravity")
    expect(normalizeIdeKind("Windsurf")).toBe("windsurf")
    expect(normalizeIdeKind("Zed")).toBe("zed")
    expect(normalizeIdeKind("OpenAgents Desktop")).toBe("openagents-desktop")
    expect(normalizeIdeKind("Custom Editor")).toBe("unknown")
  })

  it("enforces strict loopback IDE URLs and rejects remote, TLS, userinfo, and obfuscated IPs", () => {
    expect(isStrictLoopbackIdeUrl("ws://127.0.0.1:54321/")).toBe(true)
    expect(isStrictLoopbackIdeUrl("ws://localhost:54321/mcp")).toBe(true)
    expect(isStrictLoopbackIdeUrl("ws://[::1]:54321/")).toBe(true)
    expect(isStrictLoopbackIdeUrl("http://127.0.0.1:54321/sse")).toBe(true)
    expect(isStrictLoopbackIdeUrl("http://localhost:54321/sse")).toBe(true)
    expect(isStrictLoopbackIdeUrl("http://[::1]:54321/sse")).toBe(true)

    const rejectedUrls = [
      "wss://127.0.0.1:54321/",
      "https://127.0.0.1:54321/sse",
      "ws://0.0.0.0:54321/",
      "ws://192.168.1.20:54321/",
      "http://example.com:54321/sse",
      "ws://user:pass@127.0.0.1:54321/",
      "ws://0177.0.0.1:54321/",
      "ws://0x7f000001:54321/",
      "ws://127.1:54321/",
      "ws://2130706433:54321/",
      "ftp://127.0.0.1:54321/",
      ""
    ]
    for (const bad of rejectedUrls) {
      expect(isStrictLoopbackIdeUrl(bad), `expected rejected: ${bad}`).toBe(false)
    }
  })

  it("resolves lockfile directories honoring env overrides, native ~/.openagents/ide, and ~/.claude/ide read-compat", () => {
    const fakeHome = makeTempDir("oa-w3f-home-")
    const envDir = path.join(fakeHome, "custom-ide-locks")
    const dirs = resolveIdeLockfileDirectories({
      homeDir: fakeHome,
      env: {
        PSIONIC_IDE_LOCK_DIR: envDir
      }
    })
    const paths = dirs.map((d) => d.path)
    expect(paths[0]).toBe(envDir)
    expect(paths).toContain(path.join(fakeHome, ".openagents", "ide"))
    expect(paths).toContain(path.join(fakeHome, ".claude", "ide"))
    expect(dirs.find((d) => d.path === path.join(fakeHome, ".claude", "ide"))?.source).toBe(
      "claude-compat"
    )
  })

  it("checks real PID liveness via process.kill(pid, 0)", () => {
    expect(isProcessAlive(process.pid)).toBe(true)
    expect(isProcessAlive(-1)).toBe(false)
    expect(isProcessAlive(0)).toBe(false)
    expect(isProcessAlive(999_999_999)).toBe(false)
  })

  it("discovers valid companions across native & compat dirs, filters stale/invalid/non-loopback/tokenless lockfiles", () => {
    const fakeHome = makeTempDir("oa-w3f-scan-")
    const repoDir = path.join(fakeHome, "repo")
    const subDir = path.join(repoDir, "apps", "psionic-code")
    const otherDir = path.join(fakeHome, "other-project")
    fs.mkdirSync(subDir, { recursive: true })
    fs.mkdirSync(otherDir, { recursive: true })

    const nativeDir = path.join(fakeHome, ".openagents", "ide")
    const compatDir = path.join(fakeHome, ".claude", "ide")

    // 1. Valid native Cursor companion matching exact workspace
    writeLockfile(nativeDir, "51001.lock", {
      pid: 10001,
      port: 51001,
      host: "127.0.0.1",
      ideName: "Cursor",
      transport: "ws",
      authToken: "secret-cursor-token",
      workspaceFolders: [subDir]
    })

    // 2. Valid read-compat VS Code companion matching ancestor repo folder (descendant cwd)
    writeLockfile(compatDir, "51002.lock", {
      pid: 10002,
      ideName: "Visual Studio Code",
      transport: "ws",
      authToken: "secret-vscode-token",
      workspaceFolders: [repoDir]
    })

    // 3. Valid Antigravity companion for a different workspace
    writeLockfile(nativeDir, "51003.lock", {
      pid: 10003,
      port: 51003,
      host: "::1",
      ideName: "Antigravity",
      transport: "sse",
      authToken: "secret-ag-token",
      workspaceFolders: [otherDir]
    })

    // 4. Stale PID lockfile (dead PID)
    const stalePath = writeLockfile(nativeDir, "51004.lock", {
      pid: 99999,
      port: 51004,
      ideName: "JetBrains IntelliJ IDEA",
      authToken: "stale-token",
      workspaceFolders: [repoDir]
    })

    // 5. Non-loopback host lockfile (MUST reject!)
    writeLockfile(nativeDir, "51005.lock", {
      pid: 10005,
      port: 51005,
      host: "192.168.1.99",
      ideName: "Windsurf",
      authToken: "remote-token",
      workspaceFolders: [repoDir]
    })

    // 6. Non-loopback explicit URL lockfile (MUST reject!)
    writeLockfile(nativeDir, "51006.lock", {
      pid: 10006,
      url: "https://evil.example.com:51006/sse",
      ideName: "Cursor",
      authToken: "evil-token",
      workspaceFolders: [repoDir]
    })

    // 7. Missing authToken lockfile (MUST reject!)
    writeLockfile(nativeDir, "51007.lock", {
      pid: 10007,
      port: 51007,
      ideName: "VS Code",
      authToken: "   ",
      workspaceFolders: [repoDir]
    })

    // 8. Corrupted JSON lockfile
    writeLockfile(nativeDir, "51008.lock", "{not-json")

    const alivePids = new Set([10001, 10002, 10003, 10005, 10006, 10007])

    const result = discoverIdeCompanions({
      cwd: subDir,
      homeDir: fakeHome,
      env: {},
      isPidAlive: (pid) => alivePids.has(pid),
      pruneStale: true
    })

    expect(result.companions).toHaveLength(3)

    // Ranked: exact workspace match (Cursor) -> descendant match (VS Code) -> other workspace (Antigravity)
    expect(result.companions[0]!.kind).toBe("cursor")
    expect(result.companions[0]!.workspaceMatchKind).toBe("exact")
    expect(result.companions[0]!.workspaceMatch).toBe(true)

    expect(result.companions[1]!.kind).toBe("vscode")
    expect(result.companions[1]!.port).toBe(51002) // inferred from filename
    expect(result.companions[1]!.workspaceMatchKind).toBe("descendant")
    expect(result.companions[1]!.source).toBe("claude-compat")

    expect(result.companions[2]!.kind).toBe("antigravity")
    expect(result.companions[2]!.workspaceMatch).toBe(false)
    expect(result.companions[2]!.sseUrl).toBe("http://[::1]:51003/sse")

    // Verify stale lockfile was pruned from native dir
    expect(fs.existsSync(stalePath)).toBe(false)

    // Verify rejection classifications
    const reasons = result.rejected.map((r) => r.reason)
    expect(reasons).toContain("stale_pid")
    expect(reasons).toContain("non_loopback")
    expect(reasons).toContain("missing_auth_token")
    expect(reasons).toContain("invalid_json")

    // Preferred auto-connect companion picks Cursor (exact match)
    const preferred = selectPreferredIdeCompanion(result)
    expect(preferred?.id).toBe(result.companions[0]!.id)
  })

  it("matches symlinked workspaces accurately via realpath and avoids sibling prefix false positives", () => {
    const root = makeTempDir("oa-w3f-sym-")
    const realRepo = path.join(root, "real-repo")
    const siblingRepo = path.join(root, "real-repo-2")
    const nested = path.join(realRepo, "src")
    const symlinkRepo = path.join(root, "link-repo")

    fs.mkdirSync(nested, { recursive: true })
    fs.mkdirSync(siblingRepo, { recursive: true })
    fs.symlinkSync(realRepo, symlinkRepo)

    const matchViaSymlink = matchWorkspaceFolders(nested, [symlinkRepo])
    expect(matchViaSymlink.matched).toBe(true)
    expect(matchViaSymlink.kind).toBe("descendant")

    // `/real-repo` must NOT match `/real-repo-2`!
    const siblingMismatch = matchWorkspaceFolders(siblingRepo, [realRepo])
    expect(siblingMismatch.matched).toBe(false)
    expect(siblingMismatch.kind).toBe("none")
  })

  it("detects terminal IDE hint from environment and boosts matching companion rank", () => {
    expect(detectTerminalIdeHint({ CURSOR_TRACE_ID: "abc" })).toBe("cursor")
    expect(detectTerminalIdeHint({ ANTIGRAVITY_CLI_ALIAS: "ag" })).toBe("antigravity")
    expect(detectTerminalIdeHint({ TERMINAL_EMULATOR: "JetBrains-JediTerm" })).toBe("jetbrains")
    expect(detectTerminalIdeHint({ TERM_PROGRAM: "vscode" })).toBe("vscode")

    const dir = makeTempDir("oa-w3f-rank-")
    const repo = path.join(dir, "repo")
    fs.mkdirSync(repo, { recursive: true })

    writeLockfile(dir, "52001.lock", {
      pid: 20001,
      port: 52001,
      ideName: "VS Code",
      authToken: "t1",
      workspaceFolders: [repo]
    })
    writeLockfile(dir, "52002.lock", {
      pid: 20002,
      port: 52002,
      ideName: "JetBrains WebStorm",
      authToken: "t2",
      workspaceFolders: [repo]
    })

    const result = discoverIdeCompanions({
      cwd: repo,
      directories: [dir],
      env: { JETBRAINS_IDE: "WebStorm" },
      isPidAlive: () => true
    })

    expect(result.companions).toHaveLength(2)
    expect(result.companions[0]!.kind).toBe("jetbrains")
    expect(result.companions[0]!.terminalEnvMatch).toBe(true)
  })
})
