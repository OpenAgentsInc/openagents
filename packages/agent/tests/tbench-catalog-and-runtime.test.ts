// Firm reason: 6 (Unit & git-bootstrap integration tests verifying portable ~/.openagents/tbench catalog sync and dynamic cross-platform Docker/Colima discovery).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  discoverColimaBootProfile,
  discoverDockerSocketCandidates,
  discoverTBenchCatalog,
  ensureTBenchCatalogSynced,
  resolveManagedTBenchRepoDir,
  resolveTBenchSuiteRoots
} from "../src/q/tbench/index.ts"

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

const writeHarborTask = (
  rootDir: string,
  relTaskPath: string,
  opts: { readonly name: string; readonly category: string; readonly difficulty?: string }
): void => {
  const dir = path.join(rootDir, relTaskPath)
  fs.mkdirSync(path.join(dir, "environment"), { recursive: true })
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "task.toml"),
    [
      'schema_version = "1.1"',
      "[task]",
      `name = "${opts.name}"`,
      "[metadata]",
      `category = "${opts.category}"`,
      `difficulty = "${opts.difficulty ?? "medium"}"`,
      "[environment]",
      "cpus = 2",
      "memory_mb = 2048"
    ].join("\n"),
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "instruction.md"),
    `# harbor-canary BENCHMARK DATA SHOULD NEVER APPEAR\nSolve ${opts.name} cleanly.\n`,
    "utf8"
  )
  fs.writeFileSync(path.join(dir, "environment", "Dockerfile"), "FROM ubuntu:24.04\n", "utf8")
  fs.writeFileSync(path.join(dir, "tests", "test.sh"), "#!/usr/bin/env bash\nexit 0\n", "utf8")
}

describe("Portable ~/.openagents/tbench catalog & cross-platform container discovery", () => {
  it("never probes personal ~/work/... paths on a clean home directory and honors OPENAGENTS_HOME & TBENCH_DIR", () => {
    const fakeHome = makeTempDir("oa-tb-clean-home-")
    // Even if someone has ~/work/projects/repos/terminal-bench, we must NOT scan it unless explicitly configured!
    writeHarborTask(
      path.join(fakeHome, "work", "projects", "repos", "terminal-bench"),
      "tasks/should-not-be-scanned",
      { name: "terminal-bench/should-not-be-scanned", category: "leak-check" }
    )

    const cleanRoots = resolveTBenchSuiteRoots({ homeDir: fakeHome, env: {} })
    expect(cleanRoots).toEqual([])
    expect(discoverTBenchCatalog({ homeDir: fakeHome, env: {} })).toEqual([])

    // Placing a custom task in `~/.openagents/tbench/tasks` works out of the box for any user
    writeHarborTask(
      path.join(fakeHome, ".openagents", "tbench", "tasks"),
      "my-custom-task",
      { name: "custom/my-custom-task", category: "custom-ops", difficulty: "easy" }
    )
    const customDiscovered = discoverTBenchCatalog({ homeDir: fakeHome, env: {} })
    expect(customDiscovered.map((t) => t.id)).toEqual(["custom/my-custom-task"])
    expect(customDiscovered[0]?.instruction).toBe("Solve custom/my-custom-task cleanly.")

    // Explicit `TBENCH_DIR` override discovers both `tasks/` (TB 4.1) and `legacy/` (TB 2.0)
    const explicitRepo = makeTempDir("oa-tb-explicit-")
    writeHarborTask(explicitRepo, "tasks/alpha-41", {
      name: "terminal-bench/alpha-41",
      category: "Science"
    })
    writeHarborTask(explicitRepo, "legacy/beta-20", {
      name: "terminal-bench/beta-20",
      category: "security",
      difficulty: "hard"
    })
    const fromEnv = discoverTBenchCatalog({
      homeDir: fakeHome,
      env: { TBENCH_DIR: explicitRepo }
    })
    expect(fromEnv.map((t) => t.id)).toEqual([
      "tb4/alpha-41",
      "tb2/beta-20",
      "custom/my-custom-task"
    ])
  })

  it("atomically clones and updates ~/.openagents/tbench/terminal-bench via ensureTBenchCatalogSynced", async () => {
    const fakeHome = makeTempDir("oa-tb-sync-home-")
    const upstreamRepo = makeTempDir("oa-tb-upstream-git-")

    writeHarborTask(upstreamRepo, "tasks/sample-tb4", {
      name: "terminal-bench/sample-tb4",
      category: "ML"
    })
    writeHarborTask(upstreamRepo, "legacy/sample-tb2", {
      name: "terminal-bench/sample-tb2",
      category: "software-engineering",
      difficulty: "easy"
    })

    execFileSync("git", ["init", "-b", "main"], { cwd: upstreamRepo, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], {
      cwd: upstreamRepo,
      stdio: "ignore"
    })
    execFileSync("git", ["config", "user.name", "OpenAgents Test"], {
      cwd: upstreamRepo,
      stdio: "ignore"
    })
    execFileSync("git", ["add", "."], { cwd: upstreamRepo, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "Initial TB 4.1 + 2.0 catalog"], {
      cwd: upstreamRepo,
      stdio: "ignore"
    })

    const catalogOptions = {
      homeDir: fakeHome,
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        TBENCH_REPO_URL: upstreamRepo,
        TBENCH_REPO_REF: "main"
      }
    }

    const firstSync = await ensureTBenchCatalogSynced({ catalogOptions })
    expect(firstSync.ok).toBe(true)
    expect(firstSync.action).toBe("cloned")
    expect(firstSync.repoDir).toBe(resolveManagedTBenchRepoDir(catalogOptions))
    expect(firstSync.tasks.map((t) => t.id)).toEqual(["tb4/sample-tb4", "tb2/sample-tb2"])

    // Subsequent non-forced call is an instant no-op
    const secondSync = await ensureTBenchCatalogSynced({ catalogOptions })
    expect(secondSync.action).toBe("already_present")
    expect(secondSync.tasks.length).toBe(2)

    // Upstream adds a new TB 4.1 task -> `forceUpdate: true` (`/tbench sync`) pulls it cleanly
    writeHarborTask(upstreamRepo, "tasks/fresh-tb4", {
      name: "terminal-bench/fresh-tb4",
      category: "Hardware"
    })
    execFileSync("git", ["add", "."], { cwd: upstreamRepo, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "Add fresh-tb4"], {
      cwd: upstreamRepo,
      stdio: "ignore"
    })

    const updatedSync = await ensureTBenchCatalogSynced({
      catalogOptions,
      forceUpdate: true
    })
    expect(updatedSync.ok).toBe(true)
    expect(updatedSync.action).toBe("updated")
    expect(updatedSync.tasks.map((t) => t.id)).toEqual([
      "tb4/fresh-tb4",
      "tb4/sample-tb4",
      "tb2/sample-tb2"
    ])
  })

  it("discovers Docker Desktop, OrbStack, Rancher, Linux, and arbitrary user Colima/Lima sockets without hardcoded profile names", () => {
    const emptyHome = makeTempDir("oa-tb-sock-empty-")
    const emptyCandidates = discoverDockerSocketCandidates(emptyHome, {})
    const labels = emptyCandidates.map((c) => c.label)
    expect(labels).toContain("Docker Desktop")
    expect(labels).toContain("OrbStack")
    expect(labels).toContain("Rancher Desktop")
    expect(labels).toContain("System Docker (/var/run/docker.sock)")
    expect(labels.some((l) => l.includes("oa-agent0") || l.includes("fire"))).toBe(false)
    expect(discoverColimaBootProfile(emptyHome)).toBe("default")

    // User with custom Colima & Lima profiles
    const customHome = makeTempDir("oa-tb-sock-custom-")
    fs.mkdirSync(path.join(customHome, ".colima", "team-sandbox"), { recursive: true })
    fs.writeFileSync(path.join(customHome, ".colima", "team-sandbox", "colima.yaml"), "")
    fs.mkdirSync(path.join(customHome, ".lima", "ubuntu-dev", "sock"), { recursive: true })

    const customCandidates = discoverDockerSocketCandidates(customHome, {
      DOCKER_HOST: "unix:///custom/override.sock",
      XDG_RUNTIME_DIR: "/run/user/1000"
    })
    expect(customCandidates[0]?.host).toBe("unix:///custom/override.sock")
    expect(customCandidates.some((c) => c.label === "Rootless Docker")).toBe(true)
    expect(customCandidates.some((c) => c.label === "Colima (team-sandbox)")).toBe(true)
    expect(customCandidates.some((c) => c.label === "Lima (ubuntu-dev)")).toBe(true)
    expect(discoverColimaBootProfile(customHome)).toBe("team-sandbox")
  })
})
