/**
 * End-to-End Real-Binary `coalesce` CLI Test Suite (`#15088`).
 *
 * Spawns the real `node packages/coalesce-cli/bin/coalesce.mjs` executable subprocess
 * (delegating web/DB/workflow/tar/agent-mode machinery to `@openagentsinc/effuse-cli`),
 * serves a real `.tar.gz` starter archive over `node:http` via `COALESCE_CLI_REPOSITORIES`,
 * verifies both human TTY mode and coding-agent single-line JSON mode (`AI_AGENT=1`),
 * compiles (`tsc --noEmit` exit `0`) and tests (`vitest run` exit `0`) the scaffolded
 * Coalesce app, and exercises `route:list`, `workflow:list`, `event:list`, `migrate`,
 * `migrate:fresh`, `bridge:check`, `ota:sign`, `docs` (`--effuse` / `--ui`), and `dev`.
 */
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as http from "node:http"
import type * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { decodeSingleAppKey } from "@openagentsinc/coalesce/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AGENT_ENV_VARS,
  buildPmu1CanonicalPayload,
  COALESCE_CLI_VERSION,
  createTarGzBuffer,
  type Pmu1Manifest,
  REQUIRED_STARTER_SKILLS,
  verifyPmu1CanonicalPayload
} from "../src/index.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const CLI_PKG_DIR = path.resolve(__dirname, "..")
const REPO_ROOT = path.resolve(CLI_PKG_DIR, "../..")
const CLI_BIN_PATH = path.join(CLI_PKG_DIR, "bin", "coalesce.mjs")
const STARTER_TEMPLATE_DIR = path.join(REPO_ROOT, "packages", "coalesce", "templates", "starter")

interface SpawnCliResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function makeHumanBaseEnv(
  overrides: Readonly<Record<string, string | undefined>> = {}
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...process.env }
  for (const agentVar of AGENT_ENV_VARS) {
    delete clean[agentVar]
  }
  delete clean["COALESCE_FORCE_TTY"]
  delete clean["EFFUSE_FORCE_TTY"]
  delete clean["COALESCE_CLI_REPOSITORIES"]
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete clean[k]
    } else {
      clean[k] = v
    }
  }
  return clean
}

function spawnCoalesceBin(
  args: ReadonlyArray<string>,
  options: {
    readonly cwd?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly stdinText?: string | undefined
    readonly keepStdinOpen?: boolean | undefined
    readonly timeoutMs?: number | undefined
  } = {}
): Promise<SpawnCliResult> {
  const timeoutMs = options.timeoutMs ?? 60_000
  return new Promise<SpawnCliResult>((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_BIN_PATH, ...args], {
      cwd: options.cwd ?? CLI_PKG_DIR,
      env: options.env ?? makeHumanBaseEnv(),
      stdio: ["pipe", "pipe", "pipe"]
    })

    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })

    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText)
      child.stdin.end()
    } else if (!options.keepStdinOpen) {
      child.stdin.end()
    }

    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(
        new Error(
          `Subprocess coalesce ${args.join(" ")} timed out after ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
        )
      )
    }, timeoutMs)

    child.once("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })

    child.once("close", (code) => {
      clearTimeout(timer)
      resolve({
        code: code ?? 1,
        stdout,
        stderr
      })
    })
  })
}

function spawnBinary(
  cmd: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: NodeJS.ProcessEnv = makeHumanBaseEnv(),
  timeoutMs = 60_000
): Promise<SpawnCliResult> {
  return new Promise<SpawnCliResult>((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (c: string) => {
      stdout += c
    })
    child.stderr.on("data", (c: string) => {
      stderr += c
    })
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`${cmd} ${args.join(" ")} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    child.once("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

describe("Unified `coalesce` CLI real-binary E2E suite (delegating to `@openagentsinc/effuse-cli`)", () => {
  let tmpWorkspace = ""
  let fixtureServer: http.Server | null = null
  let starterTarballUrl = ""
  let tarballRequestCount = 0

  beforeAll(async () => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "coalesce-cli-e2e-"))
    const tarGzBytes = createTarGzBuffer(STARTER_TEMPLATE_DIR, {
      wrapperPrefix: "coalesce-starter-0.2.0"
    })

    fixtureServer = http.createServer((req, res) => {
      if (req.url === "/starter.tar.gz") {
        tarballRequestCount += 1
        res.writeHead(200, {
          "Content-Type": "application/gzip",
          "Content-Length": String(tarGzBytes.byteLength)
        })
        res.end(tarGzBytes)
        return
      }
      res.writeHead(404, { "Content-Type": "text/plain" })
      res.end("Not found")
    })

    await new Promise<void>((resolve) => {
      fixtureServer!.listen(0, "127.0.0.1", () => resolve())
    })
    const addr = fixtureServer.address() as net.AddressInfo
    starterTarballUrl = `http://127.0.0.1:${addr.port}/starter.tar.gz`
  })

  afterAll(async () => {
    if (fixtureServer) {
      await new Promise<void>((resolve) => {
        fixtureServer!.close(() => resolve())
      })
    }
    if (tmpWorkspace && fs.existsSync(tmpWorkspace)) {
      fs.rmSync(tmpWorkspace, { recursive: true, force: true })
    }
  })

  it("executes `bin/coalesce.mjs --version` and `--help` directly on Node >=24 with D5 1-line help", async () => {
    const stat = fs.statSync(CLI_BIN_PATH)
    expect((stat.mode & 0o111) !== 0).toBe(true)

    const verRes = await spawnCoalesceBin(["--version"])
    expect(verRes.code).toBe(0)
    expect(verRes.stdout.trim()).toBe(COALESCE_CLI_VERSION)
    expect(verRes.stderr).toBe("")

    const helpRes = await spawnCoalesceBin(["--help"])
    expect(helpRes.code).toBe(0)
    const lines = helpRes.stdout.trim().split("\n")
    const cmdIdx = lines.indexOf("Commands:")
    expect(cmdIdx).toBeGreaterThan(0)
    const commandLines = lines.slice(cmdIdx + 1)
    expect(commandLines.length).toBeGreaterThanOrEqual(10)
    for (const cmdLine of commandLines) {
      expect(cmdLine.startsWith("  ")).toBe(true)
      expect(cmdLine.length).toBeLessThanOrEqual(100)
    }
  })

  it("scaffolds interactively in human TTY mode (unsetting all agent env vars) from HTTP .tar.gz", async () => {
    const hitsBefore = tarballRequestCount
    const res = await spawnCoalesceBin(["new", "demo-human"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        COALESCE_FORCE_TTY: "1",
        COALESCE_CLI_REPOSITORIES: starterTarballUrl,
        COALESCE_CLI_LINK_NODE_MODULES: REPO_ROOT
      }),
      stdinText: "mobile\n"
    })

    expect(res.code).toBe(0)
    expect(tarballRequestCount).toBe(hitsBefore + 1)
    expect(res.stdout).toContain("Preset (fullstack, web, mobile, desktop)")
    expect(res.stdout).toContain("Created demo-human (mobile)")

    const projectDir = path.join(tmpWorkspace, "demo-human")
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(projectDir, "package.json"), "utf8")
    ) as {
      readonly name: string
      readonly dependencies: Readonly<Record<string, string>>
      readonly coalesce: {
        readonly preset: string
        readonly targets: ReadonlyArray<string>
        readonly shells: Readonly<Record<string, unknown>>
      }
    }
    expect(pkgJson.name).toBe("demo-human")
    expect(pkgJson.dependencies["@openagentsinc/effuse"]).toBeDefined()
    expect(pkgJson.dependencies["@openagentsinc/coalesce"]).toBeDefined()
    expect(pkgJson.dependencies["@openagentsinc/ui"]).toBeDefined()
    expect(pkgJson.coalesce.preset).toBe("mobile")
    expect(pkgJson.coalesce.targets).toEqual(["ios", "android"])
    expect(pkgJson.coalesce.shells["ios"]).toBeDefined()
  })

  it("runs `AI_AGENT=1 coalesce new demo-agent --web` with zero stdin hangs and exact single-line JSON stdout", async () => {
    const hitsBefore = tarballRequestCount
    const res = await spawnCoalesceBin(["new", "demo-agent", "--web"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        COALESCE_CLI_REPOSITORIES: starterTarballUrl,
        COALESCE_CLI_LINK_NODE_MODULES: REPO_ROOT
      }),
      keepStdinOpen: true
    })

    expect(res.code).toBe(0)
    expect(tarballRequestCount).toBe(hitsBefore + 1)

    const stdoutLines = res.stdout.trim().split("\n")
    expect(stdoutLines).toHaveLength(1)

    const receipt = JSON.parse(stdoutLines[0]!) as {
      readonly ok: boolean
      readonly command: string
      readonly path: string
      readonly preset: string
      readonly docsPath: string
      readonly skillsCount: number
      readonly logPath: string
    }
    expect(receipt.ok).toBe(true)
    expect(receipt.command).toBe("new")
    expect(receipt.preset).toBe("web")
    expect(receipt.skillsCount).toBe(9)
    expect(fs.existsSync(receipt.logPath)).toBe(true)
    expect(fs.existsSync(receipt.docsPath)).toBe(true)

    const projectDir = path.join(tmpWorkspace, "demo-agent")
    expect(fs.realpathSync(receipt.path)).toBe(fs.realpathSync(projectDir))

    const dotEnvRaw = fs.readFileSync(path.join(projectDir, ".env"), "utf8")
    const keyMatch = /^APP_KEY=(base64:[A-Za-z0-9+/=]+)$/m.exec(dotEnvRaw)
    expect(keyMatch).not.toBeNull()
    expect(keyMatch![1]).not.toBe("base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    const decodedKey = decodeSingleAppKey(keyMatch![1]!)
    expect(decodedKey).not.toBeNull()
    expect(decodedKey!.byteLength).toBe(32)

    expect(fs.existsSync(path.join(projectDir, "AGENTS.md"))).toBe(true)
    expect(fs.lstatSync(path.join(projectDir, "CLAUDE.md")).isSymbolicLink()).toBe(true)
    for (const skill of REQUIRED_STARTER_SKILLS) {
      expect(
        fs.existsSync(path.join(projectDir, ".agents", "skills", skill, "SKILL.md")),
        `Missing skill ${skill}`
      ).toBe(true)
    }

    const docsScriptPath = path.join(
      projectDir,
      ".agents",
      "skills",
      "writing-coalesce-apps",
      "scripts",
      "docs-path.mjs"
    )
    expect(fs.existsSync(docsScriptPath)).toBe(true)
    const coalesceDocRun = await spawnBinary(
      process.execPath,
      [docsScriptPath, "architecture"],
      projectDir
    )
    expect(coalesceDocRun.code).toBe(0)
    expect(coalesceDocRun.stdout.trim().endsWith("architecture.md")).toBe(true)

    const effuseDocRun = await spawnBinary(
      process.execPath,
      [docsScriptPath, "--effuse", "routing"],
      projectDir
    )
    expect(effuseDocRun.code).toBe(0)
    expect(effuseDocRun.stdout.trim().endsWith("routing.md")).toBe(true)

    const errRes = await spawnCoalesceBin(["new", "demo-agent", "--web"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        COALESCE_CLI_REPOSITORIES: starterTarballUrl,
        COALESCE_CLI_LINK_NODE_MODULES: REPO_ROOT
      }),
      keepStdinOpen: true
    })
    expect(errRes.code).toBe(1)
    const errLines = errRes.stdout.trim().split("\n")
    expect(errLines).toHaveLength(1)
    const errReceipt = JSON.parse(errLines[0]!) as {
      readonly ok: boolean
      readonly command: string
      readonly logPath: string
      readonly errorTail: string
    }
    expect(errReceipt.ok).toBe(false)
    expect(errReceipt.command).toBe("new")
    expect(errReceipt.errorTail).toContain("already exists")
  })

  it("scaffolds `demo-app --fullstack` compiling cleanly (`tsc --noEmit` 0), passing tests, and running all subcommands E2E", async () => {
    const newRes = await spawnCoalesceBin(["new", "demo-app", "--fullstack"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        COALESCE_CLI_REPOSITORIES: starterTarballUrl,
        COALESCE_CLI_LINK_NODE_MODULES: REPO_ROOT
      })
    })
    expect(newRes.code).toBe(0)
    const newReceipt = JSON.parse(newRes.stdout.trim()) as {
      readonly ok: boolean
      readonly preset: string
      readonly typechecked: boolean
    }
    expect(newReceipt.ok).toBe(true)
    expect(newReceipt.preset).toBe("fullstack")
    expect(newReceipt.typechecked).toBe(true)

    const appDir = path.join(tmpWorkspace, "demo-app")

    // 1. Real `tsc --noEmit` inside scaffolded app
    const tscBin = path.join(appDir, "node_modules", ".bin", "tsc")
    const tscRes = await spawnBinary(tscBin, ["--noEmit", "-p", "tsconfig.json"], appDir)
    expect(tscRes.code, `tsc failed:\n${tscRes.stdout}\n${tscRes.stderr}`).toBe(0)

    // 2. Real `vitest run` inside scaffolded app (`tests/chirps.test.ts`)
    const vitestBin = path.join(appDir, "node_modules", ".bin", "vitest")
    const vitestRes = await spawnBinary(
      vitestBin,
      ["run", "--config", "vitest.config.ts", "--maxWorkers=2"],
      appDir
    )
    expect(vitestRes.code, `vitest failed:\n${vitestRes.stdout}\n${vitestRes.stderr}`).toBe(0)
    expect(vitestRes.stdout).toContain("3 passed")

    // 3. `coalesce route:list --json` & human table
    const routeJsonRes = await spawnCoalesceBin(["route:list", "--json"], { cwd: appDir })
    expect(routeJsonRes.code).toBe(0)
    expect(routeJsonRes.stdout.trim().split("\n")).toHaveLength(1)
    const routeData = JSON.parse(routeJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly command: string
      readonly count: number
      readonly routes: ReadonlyArray<{ readonly method: string; readonly pattern: string }>
    }
    expect(routeData.ok).toBe(true)
    expect(routeData.command).toBe("route:list")
    expect(routeData.count).toBeGreaterThanOrEqual(8)
    expect(routeData.routes.some((r) => r.pattern === "/" && r.method === "GET")).toBe(true)
    expect(
      routeData.routes.some((r) => r.pattern === "/chirps/{chirp}" && r.method === "DELETE")
    ).toBe(true)
    expect(
      routeData.routes.some((r) => r.pattern === "/api/v1/chirps" && r.method === "POST")
    ).toBe(true)

    const routeHumanRes = await spawnCoalesceBin(["route:list"], { cwd: appDir })
    expect(routeHumanRes.code).toBe(0)
    expect(routeHumanRes.stdout).toContain("Method")
    expect(routeHumanRes.stdout).toContain("/api/v1/chirps")

    // 4. `coalesce workflow:list --json` & `coalesce event:list --json`
    const wfJsonRes = await spawnCoalesceBin(["workflow:list", "--json"], { cwd: appDir })
    expect(wfJsonRes.code).toBe(0)
    const wfData = JSON.parse(wfJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly workflows: ReadonlyArray<{ readonly name: string }>
    }
    expect(wfData.ok).toBe(true)
    expect(wfData.workflows).toEqual([{ name: "workspaces.onboard" }])

    const evJsonRes = await spawnCoalesceBin(["event:list", "--json"], { cwd: appDir })
    expect(evJsonRes.code).toBe(0)
    const evData = JSON.parse(evJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly count: number
    }
    expect(evData.ok).toBe(true)
    expect(evData.count).toBeGreaterThanOrEqual(10)

    // 5. `coalesce migrate`, idempotent second `migrate`, `migrate:fresh`, & production guard
    const mig1 = await spawnCoalesceBin(["migrate", "--json"], { cwd: appDir })
    expect(mig1.code).toBe(0)
    const mig1Data = JSON.parse(mig1.stdout.trim()) as {
      readonly ok: boolean
      readonly applied: ReadonlyArray<string>
      readonly batch: number
    }
    expect(mig1Data.ok).toBe(true)
    expect(mig1Data.applied).toEqual(["0001_create_chirps_table"])
    expect(mig1Data.batch).toBe(1)
    expect(fs.existsSync(path.join(appDir, "database", "database.sqlite"))).toBe(true)

    const mig2 = await spawnCoalesceBin(["migrate", "--json"], { cwd: appDir })
    expect(mig2.code).toBe(0)
    const mig2Data = JSON.parse(mig2.stdout.trim()) as {
      readonly applied: ReadonlyArray<string>
    }
    expect(mig2Data.applied).toEqual([])

    const migFresh = await spawnCoalesceBin(["migrate:fresh", "--json"], { cwd: appDir })
    expect(migFresh.code).toBe(0)
    const migFreshData = JSON.parse(migFresh.stdout.trim()) as {
      readonly ok: boolean
      readonly applied: ReadonlyArray<string>
    }
    expect(migFreshData.ok).toBe(true)
    expect(migFreshData.applied).toEqual(["0001_create_chirps_table"])

    const migProdRefused = await spawnCoalesceBin(["migrate:fresh", "--json"], {
      cwd: appDir,
      env: makeHumanBaseEnv({ APP_ENV: "production" })
    })
    expect(migProdRefused.code).toBe(1)
    const migProdErr = JSON.parse(migProdRefused.stdout.trim()) as {
      readonly ok: boolean
      readonly errorTail: string
    }
    expect(migProdErr.ok).toBe(false)
    expect(migProdErr.errorTail).toContain("production")

    // 6. `coalesce bridge:check` (both inside scaffolded app and monorepo root)
    const bridgeAppRes = await spawnCoalesceBin(["bridge:check", "--json"], { cwd: appDir })
    expect(bridgeAppRes.code).toBe(0)
    const bridgeAppData = JSON.parse(bridgeAppRes.stdout.trim()) as {
      readonly ok: boolean
      readonly rpcCount: number
      readonly cshm: {
        readonly magic: string
        readonly version: number
        readonly headerBytes: number
        readonly maxSlotBytes: number
      }
      readonly runtimeFingerprint: string
    }
    expect(bridgeAppData.ok).toBe(true)
    expect(bridgeAppData.rpcCount).toBe(49)
    expect(bridgeAppData.cshm).toEqual({
      schema: "oa.coalesce.shm.v1",
      magic: "CSHM",
      version: 1,
      headerBytes: 32,
      maxSlotBytes: 67_108_864
    })
    expect(bridgeAppData.runtimeFingerprint).toMatch(/^[0-9a-f]{64}$/)

    const bridgeRepoRes = await spawnCoalesceBin(["bridge:check", "--json"], { cwd: REPO_ROOT })
    expect(bridgeRepoRes.code).toBe(0)
    const bridgeRepoData = JSON.parse(bridgeRepoRes.stdout.trim()) as {
      readonly ok: boolean
      readonly monorepoScriptChecked: boolean
    }
    expect(bridgeRepoData.ok).toBe(true)
    expect(bridgeRepoData.monorepoScriptChecked).toBe(true)

    // 7. `coalesce ota:sign` deterministic Ed25519 signing + verification + forbidden `.wasm` rejection
    const ota1 = await spawnCoalesceBin(
      ["ota:sign", "--generation", "1", "--out", "dist/ota-a/manifest.pmu1.json", "--json"],
      { cwd: appDir }
    )
    expect(ota1.code).toBe(0)
    const ota2 = await spawnCoalesceBin(
      ["ota:sign", "--generation", "1", "--out", "dist/ota-b/manifest.pmu1.json", "--json"],
      { cwd: appDir }
    )
    expect(ota2.code).toBe(0)

    const ota1Data = JSON.parse(ota1.stdout.trim()) as {
      readonly ok: boolean
      readonly schema: string
      readonly format: string
      readonly ed25519Signature: string
      readonly publicJwkX: string
      readonly manifestPath: string
      readonly verified: boolean
    }
    const ota2Data = JSON.parse(ota2.stdout.trim()) as {
      readonly ed25519Signature: string
      readonly publicJwkX: string
    }
    expect(ota1Data.ok).toBe(true)
    expect(ota1Data.schema).toBe("oa.psionic.mobile.pmu1.v1")
    expect(ota1Data.format).toBe("PMU1")
    expect(ota1Data.verified).toBe(true)
    expect(ota1Data.publicJwkX).toBe(ota2Data.publicJwkX)
    expect(ota1Data.ed25519Signature).toBe(ota2Data.ed25519Signature)

    const writtenManifest = JSON.parse(
      fs.readFileSync(ota1Data.manifestPath, "utf8")
    ) as Pmu1Manifest
    const canonicalPayload = buildPmu1CanonicalPayload({
      format: writtenManifest.format,
      generation: writtenManifest.generation,
      runtimeFingerprint: writtenManifest.runtimeFingerprint,
      totalBytes: writtenManifest.totalBytes,
      files: writtenManifest.files
    })
    expect(
      verifyPmu1CanonicalPayload({
        canonicalPayload,
        signatureBase64Url: writtenManifest.ed25519Signature,
        publicJwkX: writtenManifest.publicJwkX
      })
    ).toBe(true)
    expect(
      verifyPmu1CanonicalPayload({
        canonicalPayload: `${canonicalPayload}\ntampered`,
        signatureBase64Url: writtenManifest.ed25519Signature,
        publicJwkX: writtenManifest.publicJwkX
      })
    ).toBe(false)

    const badBundleDir = path.join(appDir, "dist", "bad-bundle")
    fs.mkdirSync(badBundleDir, { recursive: true })
    fs.writeFileSync(path.join(badBundleDir, "index.html"), "<html></html>\n")
    fs.writeFileSync(
      path.join(badBundleDir, "exploit.wasm"),
      Buffer.from([0x00, 0x61, 0x73, 0x6d])
    )
    const badOta = await spawnCoalesceBin(
      ["ota:sign", "--bundle", badBundleDir, "--out", "dist/ota-bad/manifest.pmu1.json", "--json"],
      { cwd: appDir }
    )
    expect(badOta.code).toBe(1)

    // 8. `coalesce docs` offline path & content resolution (Coalesce + --effuse + --ui)
    const docsPathRes = await spawnCoalesceBin(["docs", "architecture", "--path"], { cwd: appDir })
    expect(docsPathRes.code).toBe(0)
    expect(docsPathRes.stdout.trim().endsWith("packages/coalesce/docs/architecture.md")).toBe(true)

    const docsContentRes = await spawnCoalesceBin(["docs", "architecture"], { cwd: appDir })
    expect(docsContentRes.code).toBe(0)
    expect(docsContentRes.stdout).toContain("2-Layer Architecture")

    const effuseDocsRes = await spawnCoalesceBin(["docs", "--effuse", "routing", "--path"], {
      cwd: appDir
    })
    expect(effuseDocsRes.code).toBe(0)
    expect(effuseDocsRes.stdout.trim().endsWith("packages/effuse/docs/routing.md")).toBe(true)

    const uiDocsJsonRes = await spawnCoalesceBin(["docs", "--ui", "gpu-canvas", "--json"], {
      cwd: appDir
    })
    expect(uiDocsJsonRes.code).toBe(0)
    const uiDocsData = JSON.parse(uiDocsJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly package: string
      readonly docsPath: string
    }
    expect(uiDocsData.ok).toBe(true)
    expect(uiDocsData.package).toBe("@openagentsinc/ui")
    expect(uiDocsData.docsPath.endsWith("gpu-canvas.md")).toBe(true)

    // 9. `coalesce dev --once --json` live multi-process orchestration + `/up` probe + graceful SIGTERM drain
    const devOnceRes = await spawnCoalesceBin(["dev", "--once", "--json"], { cwd: appDir })
    expect(
      devOnceRes.code,
      `dev --once failed:\n${devOnceRes.stdout}\n${devOnceRes.stderr}`
    ).toBe(0)
    const devOnceData = JSON.parse(devOnceRes.stdout.trim()) as {
      readonly ok: boolean
      readonly healthStatus: number
      readonly processes: ReadonlyArray<string>
    }
    expect(devOnceData.ok).toBe(true)
    expect(devOnceData.healthStatus).toBe(200)
    expect(devOnceData.processes).toContain("server")
    expect(devOnceData.processes).toContain("worker")
  })
})
