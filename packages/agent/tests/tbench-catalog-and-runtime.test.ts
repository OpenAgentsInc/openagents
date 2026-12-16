// Firm reason: 6 (Unit & git-bootstrap integration tests verifying portable ~/.openagents/tbench catalog sync and dynamic cross-platform Docker/Colima discovery).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildComposeDownArgs,
  buildComposeLogsArgs,
  buildComposeUpArgs,
  buildHarborBaseComposeYaml,
  buildTBenchComposeEnvVars,
  detectComposeVncEndpoint,
  detectDockerComposeCommand,
  discoverColimaBootProfile,
  discoverDockerSocketCandidates,
  discoverTBenchCatalog,
  ensureDockerDiskHeadroom,
  ensureTBenchCatalogSynced,
  ensureTBenchTaskImage,
  formatDotEnvFile,
  loadTBenchTaskFromDirectory,
  parseComposePsOutput,
  parseDockerComposeServices,
  parseDockerSizeToBytes,
  resolveManagedTBenchRepoDir,
  resolveTBenchSuiteRoots,
  startTBenchTaskContainer,
  stopTBenchContainerSession,
  verifyTBenchContainerSession,
  type SpawnCommandResult,
  type TBenchCommandRunner,
  type TBenchRuntimeInfo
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

const okResult = (stdout = "", stderr = ""): SpawnCommandResult => ({
  exitCode: 0,
  timedOut: false,
  stdout,
  stderr,
  combined: [stdout, stderr].filter(Boolean).join("\n")
})

const failResult = (exitCode: number, stderr = "failed"): SpawnCommandResult => ({
  exitCode,
  timedOut: false,
  stdout: "",
  stderr,
  combined: stderr
})

const mockRuntime: TBenchRuntimeInfo = {
  dockerBin: "/usr/local/bin/docker",
  dockerHost: "unix:///tmp/mock-colima/docker.sock",
  endpointLabel: "Colima (mock)",
  serverVersion: "27.1.0",
  osArch: "linux/arm64",
  startedColimaProfile: null,
  hasNvidiaGpu: false
}

describe("Multi-container docker-compose.yaml catalog & runtime orchestration (#14738)", () => {
  it("detects docker-compose.yaml / .yml, selects primary service, and parses service artifacts + verifier.env + verifier.collect", () => {
    const root = makeTempDir("oa-tb-compose-cat-")

    // 1. Multi-service compose task with `main`, inline table service artifacts, verifier.env, verifier.collect
    const paymentsDir = path.join(root, "payments-pipeline-fix")
    fs.mkdirSync(path.join(paymentsDir, "environment"), { recursive: true })
    fs.mkdirSync(path.join(paymentsDir, "tests"), { recursive: true })
    fs.writeFileSync(
      path.join(paymentsDir, "task.toml"),
      [
        'schema_version = "1.2"',
        "artifacts = [",
        '  "/app/src/",',
        '  { source = "/tmp/kafka-snapshot.tgz", service = "kafka" },',
        "]",
        "[task]",
        'name = "terminal-bench/payments-pipeline-fix"',
        "[metadata]",
        'category = "Software"',
        "[verifier]",
        'environment_mode = "separate"',
        "timeout_sec = 300",
        "[verifier.env]",
        'CUSTOMER_HOST = "customer"',
        'KAFKA_BROKERS = "kafka:9092"',
        "[[verifier.collect]]",
        'service = "kafka"',
        'command = "tar czf /tmp/kafka-snapshot.tgz -C /tmp/kafka-logs ."',
        "timeout_sec = 60",
        "[environment]",
        "cpus = 4",
        "memory_mb = 8192"
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(paymentsDir, "instruction.md"), "Fix payments worker latency.\n", "utf8")
    fs.writeFileSync(path.join(paymentsDir, "environment", "Dockerfile"), "FROM python:3.12-slim\n", "utf8")
    fs.writeFileSync(
      path.join(paymentsDir, "environment", "docker-compose.yaml"),
      [
        "services:",
        "  seeder:",
        "    build:",
        "      context: ./seeder",
        "  main:",
        "    depends_on:",
        "      kafka:",
        "        condition: service_healthy",
        "  kafka:",
        "    image: apache/kafka-native:4.3.1",
        "  customer:",
        "    build:",
        "      context: ./customer"
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(paymentsDir, "tests", "Dockerfile"), "FROM python:3.12-slim\n", "utf8")
    fs.writeFileSync(path.join(paymentsDir, "tests", "test.sh"), "#!/bin/bash\nexit 0\n", "utf8")

    const paymentsTask = loadTBenchTaskFromDirectory(paymentsDir, "tb4", "TB 4.1")
    expect(paymentsTask).not.toBeNull()
    expect(paymentsTask?.composeFilePath).toBe(path.join(paymentsDir, "environment", "docker-compose.yaml"))
    expect(paymentsTask?.composeServices).toEqual(["seeder", "main", "kafka", "customer"])
    expect(paymentsTask?.primaryService).toBe("main")
    expect(paymentsTask?.artifacts).toEqual(["/app/src/"])
    expect(paymentsTask?.serviceArtifacts).toEqual([
      { source: "/app/src/" },
      { source: "/tmp/kafka-snapshot.tgz", service: "kafka" }
    ])
    expect(paymentsTask?.verifierEnv).toEqual({
      CUSTOMER_HOST: "customer",
      KAFKA_BROKERS: "kafka:9092"
    })
    expect(paymentsTask?.verifierCollect).toEqual([
      {
        service: "kafka",
        command: "tar czf /tmp/kafka-snapshot.tgz -C /tmp/kafka-logs .",
        timeoutSec: 60
      }
    ])

    // 2. `.yml` fallback & primary service heuristic (`working_dir` > `build` > first)
    const ymlDir = path.join(root, "yml-stack")
    fs.mkdirSync(path.join(ymlDir, "environment"), { recursive: true })
    fs.mkdirSync(path.join(ymlDir, "tests"), { recursive: true })
    fs.writeFileSync(path.join(ymlDir, "task.toml"), '[task]\nname = "yml-stack"\n', "utf8")
    fs.writeFileSync(path.join(ymlDir, "instruction.md"), "Inspect service.\n", "utf8")
    fs.writeFileSync(
      path.join(ymlDir, "environment", "docker-compose.yml"),
      [
        "services:",
        "  db:",
        "    image: postgres:16",
        "  worker:",
        "    build: .",
        "    working_dir: /workspace",
        "networks:",
        "  internal:"
      ].join("\n"),
      "utf8"
    )
    const ymlTask = loadTBenchTaskFromDirectory(ymlDir, "custom", "Custom")
    expect(ymlTask?.composeFilePath).toBe(path.join(ymlDir, "environment", "docker-compose.yml"))
    expect(ymlTask?.composeServices).toEqual(["db", "worker"])
    expect(ymlTask?.primaryService).toBe("worker")

    // 3. `client` preferred over non-main services
    const parsedClient = parseDockerComposeServices(
      "services:\n  redis:\n    image: redis:7\n  client:\n    image: ${T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME}\n"
    )
    expect(parsedClient.primaryService).toBe("client")
    expect(parsedClient.serviceMeta["client"]?.hasImage).toBe(true)

    // 4. Single-Dockerfile task leaves compose fields undefined
    writeHarborTask(root, "single-container", { name: "single-container", category: "ops" })
    const singleTask = loadTBenchTaskFromDirectory(path.join(root, "single-container"), "tb4", "TB 4.1")
    expect(singleTask?.composeFilePath).toBeUndefined()
    expect(singleTask?.composeServices).toBeUndefined()
    expect(singleTask?.primaryService).toBeUndefined()
  })

  it("generates Harbor/TB 4.1 .env substitution files and base compose overlays accurately", () => {
    const vars = buildTBenchComposeEnvVars({
      task: { slug: "heat-pump-warranty", taskDir: "/tmp/my tasks/hpw", cpus: 2, memoryMb: 4096 },
      projectName: "oa-tb-heat-pump-warranty-abc123",
      imageTag: "oa-tbench/heat-pump-warranty:deadbeef1234",
      containerName: "oa-tb-ui-heat-pump-warranty-abc123",
      trialDir: "/tmp/trials/hpw-1"
    })
    expect(vars["COMPOSE_PROJECT_NAME"]).toBe("oa-tb-heat-pump-warranty-abc123")
    expect(vars["T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME"]).toBe(
      "oa-tbench/heat-pump-warranty:deadbeef1234"
    )
    expect(vars["T_BENCH_CONTAINER_LOGS_PATH"]).toBe("/logs")
    expect(vars["T_BENCH_TASK_LOGS_PATH"]).toBe(path.join("/tmp/trials/hpw-1", "logs"))

    const envText = formatDotEnvFile(vars)
    expect(envText).toContain('HARBOR_TASK_DIR="/tmp/my tasks/hpw"')
    expect(envText).toContain("T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME=oa-tbench/heat-pump-warranty:deadbeef1234")

    // When task compose omits build & image for `main`, base overlay injects build + image + sleep infinity
    const baseWithoutTaskBuild = buildHarborBaseComposeYaml({
      primaryService: "main",
      taskSlug: "payments-pipeline-fix",
      projectName: "oa-tb-payments-abc123",
      conversationId: "conv-1",
      envDir: "/tmp/payments/environment",
      hasEnvironmentDockerfile: true,
      primaryHasBuildInTaskCompose: false,
      primaryHasImageInTaskCompose: false
    })
    expect(baseWithoutTaskBuild).toContain("image: ${T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME}")
    expect(baseWithoutTaskBuild).toContain('dockerfile: "Dockerfile"')
    expect(baseWithoutTaskBuild).toContain('command: ["sh", "-c", "sleep infinity"]')

    // When task compose defines its own custom build (e.g. Dockerfile.agent), base overlay must NOT clobber `build:`
    const baseWithTaskBuild = buildHarborBaseComposeYaml({
      primaryService: "main",
      taskSlug: "intrastat-meldung",
      projectName: "oa-tb-intrastat-abc123",
      conversationId: "conv-1",
      envDir: "/tmp/intrastat/environment",
      hasEnvironmentDockerfile: true,
      primaryHasBuildInTaskCompose: true,
      primaryHasImageInTaskCompose: false
    })
    expect(baseWithTaskBuild).not.toContain("build:")
    expect(baseWithTaskBuild).toContain("image: ${T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME}")
  })

  it("detects docker compose v2 vs docker-compose v1 with DOCKER_HOST and builds lifecycle args", async () => {
    const v2Calls: Array<{ bin: string; args: ReadonlyArray<string>; dockerHost?: string | undefined }> = []
    const v2Spec = await detectDockerComposeCommand({
      dockerBin: "/usr/local/bin/docker",
      dockerHost: "unix:///tmp/colima.sock",
      runCommand: async (opts) => {
        v2Calls.push({ bin: opts.bin, args: opts.args, dockerHost: opts.env?.["DOCKER_HOST"] })
        return okResult("Docker Compose version v2.29.2")
      }
    })
    expect(v2Spec).toEqual({
      bin: "/usr/local/bin/docker",
      prefixArgs: ["compose"],
      version: "v2"
    })
    expect(v2Calls[0]?.dockerHost).toBe("unix:///tmp/colima.sock")

    // Fallback to v1 when `docker compose version` fails
    const v1Spec = await detectDockerComposeCommand({
      dockerBin: "/usr/local/bin/docker",
      dockerHost: "unix:///tmp/colima.sock",
      resolveComposeBin: () => "/usr/local/bin/docker-compose",
      runCommand: async (opts) =>
        opts.bin.endsWith("docker-compose")
          ? okResult("docker-compose version 1.29.2")
          : failResult(1, "unknown docker command: compose")
    })
    expect(v1Spec).toEqual({
      bin: "/usr/local/bin/docker-compose",
      prefixArgs: [],
      version: "v1"
    })

    // Returns null when neither is installed
    const missingSpec = await detectDockerComposeCommand({
      dockerBin: "/usr/local/bin/docker",
      dockerHost: null,
      resolveComposeBin: () => null,
      runCommand: async () => failResult(1, "not found")
    })
    expect(missingSpec).toBeNull()

    // Command arg construction differences between v2 and v1
    const v2Up = buildComposeUpArgs({
      composeCommand: v2Spec!,
      projectName: "oa-tb-demo-123456",
      projectDir: "/tmp/env",
      envFilePath: "/tmp/trial/.env",
      composeFiles: ["/tmp/trial/base.yaml", "/tmp/env/docker-compose.yaml"],
      wait: true,
      waitTimeoutSec: 90
    })
    expect(v2Up).toEqual([
      "compose",
      "-p",
      "oa-tb-demo-123456",
      "--project-directory",
      "/tmp/env",
      "--env-file",
      "/tmp/trial/.env",
      "-f",
      "/tmp/trial/base.yaml",
      "-f",
      "/tmp/env/docker-compose.yaml",
      "up",
      "-d",
      "--build",
      "--wait",
      "--wait-timeout",
      "90"
    ])

    const v1Up = buildComposeUpArgs({
      composeCommand: v1Spec!,
      projectName: "oa-tb-demo-123456",
      composeFiles: ["/tmp/env/docker-compose.yaml"],
      wait: true,
      waitTimeoutSec: 90
    })
    expect(v1Up).not.toContain("--wait")
    expect(v1Up[0]).toBe("-p")

    const downArgs = buildComposeDownArgs({
      composeCommand: v2Spec!,
      projectName: "oa-tb-demo-123456",
      composeFiles: ["/tmp/env/docker-compose.yaml"],
      timeoutSec: 10
    })
    expect(downArgs.slice(-5)).toEqual(["down", "-v", "--remove-orphans", "--timeout", "10"])

    const logsArgs = buildComposeLogsArgs({
      composeCommand: v2Spec!,
      projectName: "oa-tb-demo-123456",
      composeFiles: ["/tmp/env/docker-compose.yaml"],
      service: "kafka",
      tail: 50,
      since: "5m"
    })
    expect(logsArgs.slice(-7)).toEqual(["logs", "--no-color", "--tail", "50", "--since", "5m", "kafka"])
  })

  it("parses compose ps JSON (NDJSON & array) and v1 text table plus Docker system df disk hygiene", async () => {
    const ndjson = [
      JSON.stringify({
        ID: "abcdef1234567890",
        Name: "oa-tb-hpw-main-1",
        Service: "main",
        State: "running",
        Health: "healthy",
        Ports: ""
      }),
      JSON.stringify({
        ID: "1122334455667788",
        Name: "oa-tb-hpw-warranty-portal-1",
        Service: "warranty-portal",
        State: "running",
        Health: "healthy",
        Publishers: [{ TargetPort: 8000, PublishedPort: 0, Protocol: "tcp" }]
      })
    ].join("\n")
    const parsed = parseComposePsOutput(ndjson)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({ service: "main", state: "running", health: "healthy" })
    expect(parsed[1]).toMatchObject({ service: "warranty-portal", ports: "8000/tcp" })

    expect(parseDockerSizeToBytes("5.36GB")).toBe(5_360_000_000)
    expect(parseDockerSizeToBytes("512MB")).toBe(512_000_000)
    expect(parseDockerSizeToBytes("0B")).toBe(0)

    const executedArgs: Array<ReadonlyArray<string>> = []
    const diskRes = await ensureDockerDiskHeadroom({
      runtime: mockRuntime,
      keepImageTag: "oa-tbench/current:keep123",
      runCommand: async (opts) => {
        executedArgs.push(opts.args)
        if (opts.args[0] === "system" && opts.args[1] === "df") {
          return okResult(
            [
              JSON.stringify({ Type: "Images", Size: "12.5GB", Reclaimable: "6.2GB (49%)" }),
              JSON.stringify({ Type: "Build Cache", Size: "5.4GB", Reclaimable: "5.4GB" })
            ].join("\n")
          )
        }
        if (opts.args[0] === "images") {
          return okResult(
            [
              "oa-tbench/current:keep123",
              "oa-tbench/stale:old111",
              "oa-tbench-verifier/old-task:abc",
              "ubuntu:24.04"
            ].join("\n")
          )
        }
        return okResult()
      }
    })
    expect(diskRes.checked).toBe(true)
    expect(diskRes.pruned).toBe(true)
    expect(diskRes.prunedImages).toEqual(["oa-tbench/stale:old111", "oa-tbench-verifier/old-task:abc"])
    expect(executedArgs.some((a) => a[0] === "builder" && a[1] === "prune")).toBe(true)
  })

  it("runs full compose lifecycle (boot -> verify -> stop) and rolls back cleanly with zero leaked resources on failure", async () => {
    const root = makeTempDir("oa-tb-lifecycle-")
    const taskDir = path.join(root, "warranty-stack")
    const trialsRoot = path.join(root, "trials")
    fs.mkdirSync(path.join(taskDir, "environment"), { recursive: true })
    fs.mkdirSync(path.join(taskDir, "tests"), { recursive: true })
    fs.writeFileSync(
      path.join(taskDir, "task.toml"),
      [
        'schema_version = "1.2"',
        'artifacts = ["/app/out/", { source = "/audit/decisions.json", service = "warranty-portal" }]',
        "[task]",
        'name = "terminal-bench/warranty-stack"',
        "[verifier]",
        'environment_mode = "separate"',
        "timeout_sec = 120",
        "[verifier.env]",
        'PORTAL_URL = "http://warranty-portal:8000"',
        "[[verifier.collect]]",
        'service = "warranty-portal"',
        'command = "sync"'
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(taskDir, "instruction.md"), "Submit decisions.\n", "utf8")
    fs.writeFileSync(path.join(taskDir, "environment", "Dockerfile"), "FROM python:3.13-slim\nWORKDIR /workspace\n", "utf8")
    fs.writeFileSync(
      path.join(taskDir, "environment", "docker-compose.yaml"),
      [
        "services:",
        "  main:",
        "    build:",
        "      context: .",
        "      dockerfile: Dockerfile",
        "  warranty-portal:",
        "    image: python:3.13-slim"
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(taskDir, "tests", "Dockerfile"), "FROM python:3.13-slim\n", "utf8")
    fs.writeFileSync(path.join(taskDir, "tests", "test.sh"), "#!/bin/bash\nexit 0\n", "utf8")

    const task = loadTBenchTaskFromDirectory(taskDir, "tb4", "TB 4.1")!
    expect(task.composeFilePath).toBeDefined()

    const calls: Array<{ bin: string; args: ReadonlyArray<string> }> = []
    const streamedLines: Array<string> = []
    const mockRunner: TBenchCommandRunner = async (opts) => {
      calls.push({ bin: opts.bin, args: opts.args })
      if (opts.args[0] === "compose" && opts.args[1] === "version") {
        return okResult("Docker Compose version v2.29.2")
      }
      if (opts.args[0] === "system" && opts.args[1] === "df") {
        return okResult(JSON.stringify({ Type: "Images", Size: "500MB", Reclaimable: "100MB" }))
      }
      if (opts.args[0] === "compose" && opts.args.includes("up")) {
        opts.onLine?.("[+] Building warranty-portal")
        opts.onLine?.("[+] Running 2/2")
        return okResult("Container warranty-portal Healthy\nContainer main Started")
      }
      if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("-q")) {
        const svc = opts.args[opts.args.length - 1]
        return okResult(svc === "warranty-portal" ? "portal9999990000" : "main111111222233")
      }
      if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("--format")) {
        return okResult(
          [
            JSON.stringify({ ID: "main11111122", Service: "main", State: "running", Health: "healthy" }),
            JSON.stringify({ ID: "portal999999", Service: "warranty-portal", State: "running", Health: "healthy" })
          ].join("\n")
        )
      }
      if (opts.args[0] === "inspect" && opts.args[2]?.includes("WorkingDir")) {
        return okResult("/oa-tb-warranty-stack-main-1|/workspace")
      }
      if (opts.args[0] === "inspect" && opts.args[2]?.includes("NetworkMode")) {
        return okResult("default|oa-tb-warranty-stack_default ")
      }
      if (opts.args[0] === "image" && opts.args[1] === "inspect") {
        return okResult("sha256:cached (arm64)")
      }
      if (opts.args[0] === "exec" && opts.args.some((a) => a.includes("reward.txt"))) {
        return okResult("1")
      }
      return okResult()
    }

    const prepared = await ensureTBenchTaskImage({
      task,
      runtime: mockRuntime,
      runCommand: mockRunner
    })
    expect(prepared.imageTag).toMatch(/^oa-tbench\/warranty-stack:/)

    const session = await startTBenchTaskContainer({
      conversationId: "conv-test",
      task,
      runtime: mockRuntime,
      imageTag: prepared.imageTag,
      imageSource: prepared.source,
      trialsRootDir: trialsRoot,
      runCommand: mockRunner,
      progress: {
        onStepOutput: (_id, line) => streamedLines.push(line)
      }
    })
    expect(session.composeProjectName).toMatch(/^oa-tb-warranty-stack-/)
    expect(session.containerName).toBe("oa-tb-warranty-stack-main-1")
    expect(session.containerWorkdir).toBe("/workspace")
    expect(session.primaryService).toBe("main")
    expect(streamedLines).toContain("[+] Building warranty-portal")
    expect(fs.existsSync(session.composeEnvFilePath!)).toBe(true)
    expect(fs.existsSync(session.composeBaseFilePath!)).toBe(true)

    const verifyRes = await verifyTBenchContainerSession(session, undefined, {
      runCommand: mockRunner
    })
    expect(verifyRes.passed).toBe(true)
    expect(verifyRes.reward).toBe(1)
    // Verifier ran [[verifier.collect]] on warranty-portal, booted on compose network with verifier.env,
    // and copied trailing-slash `/app/out/.` from main + `/audit/decisions.json` from warranty-portal
    expect(calls.some((c) => c.args[0] === "exec" && c.args[1] === "portal9999990000" && c.args[4] === "sync")).toBe(true)
    const verRunCall = calls.find((c) => c.args[0] === "run" && c.args.includes("--network"))
    expect(verRunCall?.args).toContain("oa-tb-warranty-stack_default")
    expect(verRunCall?.args).toContain("PORTAL_URL=http://warranty-portal:8000")
    expect(calls.some((c) => c.args[0] === "cp" && c.args[1] === "oa-tb-warranty-stack-main-1:/app/out/.")).toBe(true)
    expect(calls.some((c) => c.args[0] === "cp" && c.args[1] === "portal9999990000:/audit/decisions.json")).toBe(true)

    await stopTBenchContainerSession(session, { runCommand: mockRunner })
    const downCall = calls.find((c) => c.args[0] === "compose" && c.args.includes("down"))
    expect(downCall).toBeDefined()
    expect(downCall?.args).toContain("-v")
    expect(downCall?.args).toContain("--remove-orphans")
    expect(fs.existsSync(session.trialDir!)).toBe(false)

    // Rollback check: when a service becomes unhealthy during boot, `down -v` MUST run so zero resources leak
    const rollbackCalls: Array<ReadonlyArray<string>> = []
    await expect(
      startTBenchTaskContainer({
        conversationId: "conv-fail",
        task,
        runtime: mockRuntime,
        imageTag: prepared.imageTag,
        imageSource: prepared.source,
        trialsRootDir: trialsRoot,
        runCommand: async (opts) => {
          rollbackCalls.push(opts.args)
          if (opts.args[0] === "compose" && opts.args[1] === "version") return okResult("v2.29.2")
          if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("-q")) {
            return okResult("main11111122")
          }
          if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("--format")) {
            return okResult(
              JSON.stringify({
                ID: "portal999",
                Service: "warranty-portal",
                State: "running",
                Health: "unhealthy"
              })
            )
          }
          if (opts.args[0] === "compose" && opts.args.includes("logs")) {
            return okResult("Traceback: bind failed")
          }
          if (opts.args[0] === "inspect") return okResult("/main-1|/workspace")
          return okResult()
        }
      })
    ).rejects.toThrow(/unhealthy/i)
    expect(rollbackCalls.some((a) => a.includes("down") && a.includes("-v") && a.includes("--remove-orphans"))).toBe(true)
  })

  it("keeps single-Dockerfile start and stop behavior completely unchanged (never invokes compose)", async () => {
    const root = makeTempDir("oa-tb-single-")
    writeHarborTask(root, "plain-task", { name: "terminal-bench/plain-task", category: "ops" })
    const task = loadTBenchTaskFromDirectory(path.join(root, "plain-task"), "tb4", "TB 4.1")!
    const calls: Array<ReadonlyArray<string>> = []
    const runner: TBenchCommandRunner = async (opts) => {
      calls.push(opts.args)
      if (opts.args[0] === "image" && opts.args[1] === "inspect") return okResult("/app")
      if (opts.args[0] === "run") return okResult("abcdef1234567890")
      return okResult()
    }

    const session = await startTBenchTaskContainer({
      conversationId: "conv-single",
      task,
      runtime: mockRuntime,
      imageTag: "oa-tbench/plain-task:abc123",
      imageSource: "cached",
      trialsRootDir: path.join(root, "trials"),
      runCommand: runner
    })
    expect(session.composeProjectName).toBeUndefined()
    expect(calls.some((a) => a[0] === "compose")).toBe(false)
    expect(calls.some((a) => a[0] === "run" && a[1] === "-d")).toBe(true)

    await stopTBenchContainerSession(session, { runCommand: runner })
    expect(calls.some((a) => a[0] === "rm" && a[1] === "-f" && a[2] === session.containerName)).toBe(true)
  })

  it("detects VNC port 5900 endpoints from compose YAML and live ps output and attaches session.vnc (#14741)", async () => {
    const vncComposeYaml = `
services:
  main:
    build:
      context: .
    working_dir: /app
  legacy-workstation:
    image: example/legacy-gui:latest
    expose:
      - "5900"
    ports:
      - "127.0.0.1:15900:5900/tcp"
`
    const parsed = parseDockerComposeServices(vncComposeYaml)
    expect(parsed.primaryService).toBe("main")
    expect(parsed.serviceMeta["legacy-workstation"]?.exposedPorts).toEqual([5900])
    expect(parsed.vncEndpoint).toEqual({ host: "legacy-workstation", port: 5900 })

    // Supports inline array and long target syntax as well
    const inlineYaml = `
services:
  client:
    image: busybox
    ports: [8080, "5900:5900"]
  desktop:
    image: vnc-box
    ports:
      - target: 5900
        published: 5901
`
    expect(detectComposeVncEndpoint(inlineYaml, undefined, "client")).toEqual({
      host: "desktop",
      port: 5900
    })

    // Runtime `docker compose ps` status overrides when YAML omits ports/expose
    const noPortYaml = `
services:
  main:
    working_dir: /app
  gui-box:
    image: vnc-box
`
    expect(detectComposeVncEndpoint(noPortYaml, undefined, "main")).toBeUndefined()
    expect(
      detectComposeVncEndpoint(
        noPortYaml,
        [
          { service: "main", state: "running" },
          { service: "gui-box", state: "running", ports: "0.0.0.0:5900->5900/tcp" }
        ],
        "main"
      )
    ).toEqual({ host: "gui-box", port: 5900 })

    // End-to-end mocked startTBenchTaskContainer attaches session.vnc for VNC compose stacks
    const root = makeTempDir("oa-tb-vnc-")
    writeHarborTask(root, "legacy-utility-triage", {
      name: "terminal-bench/legacy-utility-triage",
      category: "operations"
    })
    fs.writeFileSync(
      path.join(root, "legacy-utility-triage", "environment", "docker-compose.yaml"),
      vncComposeYaml,
      "utf8"
    )
    const task = loadTBenchTaskFromDirectory(
      path.join(root, "legacy-utility-triage"),
      "tb4",
      "TB 4.1"
    )!
    const runner: TBenchCommandRunner = async (opts) => {
      if (opts.args[0] === "compose" && opts.args[1] === "version") return okResult("v2.29.2")
      if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("-q")) {
        return okResult("main12345678")
      }
      if (opts.args[0] === "compose" && opts.args.includes("ps") && opts.args.includes("--format")) {
        return okResult(
          [
            JSON.stringify({ ID: "main12345678", Service: "main", State: "running" }),
            JSON.stringify({
              ID: "vnc87654321",
              Service: "legacy-workstation",
              State: "running",
              Publishers: [{ TargetPort: 5900, PublishedPort: 15900, Protocol: "tcp" }]
            })
          ].join("\n")
        )
      }
      if (opts.args[0] === "inspect") return okResult("/legacy-main-1|/app")
      return okResult()
    }

    const session = await startTBenchTaskContainer({
      conversationId: "conv-vnc",
      task,
      runtime: mockRuntime,
      imageTag: "oa-tbench/legacy-utility-triage:abc123",
      imageSource: "cached",
      trialsRootDir: path.join(root, "trials"),
      runCommand: runner
    })
    expect(session.vnc).toEqual({ host: "legacy-workstation", port: 5900 })
  })
})

