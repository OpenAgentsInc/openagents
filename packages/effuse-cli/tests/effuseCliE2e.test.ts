/**
 * End-to-End Real-Binary `effuse` CLI Test Suite.
 *
 * Spawns the real `node packages/effuse-cli/bin/effuse.mjs` executable subprocess
 * (zero `tsx` or `bun`), serves a real `.tar.gz` starter archive over `node:http` via
 * `EFFUSE_CLI_REPOSITORIES`, verifies `--version`/`--help`, human TTY mode, and
 * coding-agent single-line JSON mode (`AI_AGENT=1 effuse new demo-agent --api`),
 * and verifies `effuse new demo-fullstack --fullstack` compiling (`tsc --noEmit` exit `0`),
 * passing `vitest run` (`0`), and running `route:list`, `workflow:list`, `event:list`,
 * `migrate`, `migrate:fresh`, `docs`, and `dev --once`.
 */
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import * as http from "node:http"
import type * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { decodeSingleAppKey } from "@openagentsinc/effuse/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AGENT_ENV_VARS,
  createTarGzBuffer,
  EFFUSE_CLI_VERSION,
  REQUIRED_EFFUSE_SKILLS,
  stripAnsi
} from "../src/index.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const CLI_PKG_DIR = path.resolve(__dirname, "..")
const REPO_ROOT = path.resolve(CLI_PKG_DIR, "../..")
const CLI_BIN_PATH = path.join(CLI_PKG_DIR, "bin", "effuse.mjs")
const STARTER_TEMPLATE_DIR = path.join(REPO_ROOT, "packages", "effuse", "templates", "starter")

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
  delete clean["EFFUSE_FORCE_TTY"]
  delete clean["EFFUSE_CLI_REPOSITORIES"]
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) {
      delete clean[k]
    } else {
      clean[k] = v
    }
  }
  return clean
}

function spawnEffuseBin(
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
          `Subprocess effuse ${args.join(" ")} timed out after ${timeoutMs}ms.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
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

describe("Standalone `effuse` CLI real-binary E2E suite", () => {
  let tmpWorkspace = ""
  let fixtureServer: http.Server | null = null
  let starterTarballUrl = ""
  let tarballRequestCount = 0

  beforeAll(async () => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-cli-e2e-"))
    const tarGzBytes = createTarGzBuffer(STARTER_TEMPLATE_DIR, {
      wrapperPrefix: "effuse-starter-0.1.0"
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

  it("executes `bin/effuse.mjs --version` and `--help` directly on Node >=24 with D5 1-line help", async () => {
    expect(stripAnsi("\u001b[32mok\u001b[0m")).toBe("ok")

    const stat = fs.statSync(CLI_BIN_PATH)
    expect((stat.mode & 0o111) !== 0).toBe(true)

    const verRes = await spawnEffuseBin(["--version"])
    expect(verRes.code).toBe(0)
    expect(verRes.stdout.trim()).toBe(EFFUSE_CLI_VERSION)
    expect(verRes.stderr).toBe("")

    const helpRes = await spawnEffuseBin(["--help"])
    expect(helpRes.code).toBe(0)
    const lines = helpRes.stdout.trim().split("\n")
    const cmdIdx = lines.indexOf("Commands:")
    expect(cmdIdx).toBeGreaterThan(0)
    const commandLines = lines.slice(cmdIdx + 1)
    expect(commandLines.length).toBe(10)
    for (const cmdLine of commandLines) {
      expect(cmdLine.startsWith("  ")).toBe(true)
      expect(cmdLine.length).toBeLessThanOrEqual(100)
    }
  })

  it("scaffolds interactively in human TTY mode (unsetting all agent env vars) from HTTP .tar.gz", async () => {
    const hitsBefore = tarballRequestCount
    const res = await spawnEffuseBin(["new", "demo-human"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        EFFUSE_FORCE_TTY: "1",
        EFFUSE_CLI_REPOSITORIES: starterTarballUrl,
        EFFUSE_CLI_LINK_NODE_MODULES: REPO_ROOT
      }),
      stdinText: "api\n"
    })

    expect(res.code).toBe(0)
    expect(tarballRequestCount).toBe(hitsBefore + 1)
    expect(res.stdout).toContain("Preset (fullstack, api)")
    expect(res.stdout).toContain("Created demo-human (api)")

    const projectDir = path.join(tmpWorkspace, "demo-human")
    const pkgJson = JSON.parse(
      fs.readFileSync(path.join(projectDir, "package.json"), "utf8")
    ) as {
      readonly name: string
      readonly effuse: { readonly preset: string }
    }
    expect(pkgJson.name).toBe("demo-human")
    expect(pkgJson.effuse.preset).toBe("api")
  })

  it("runs `AI_AGENT=1 effuse new demo-agent --api` with zero stdin hangs and exact single-line JSON stdout", async () => {
    const hitsBefore = tarballRequestCount
    const res = await spawnEffuseBin(["new", "demo-agent", "--api"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        EFFUSE_CLI_REPOSITORIES: starterTarballUrl,
        EFFUSE_CLI_LINK_NODE_MODULES: REPO_ROOT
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
    expect(receipt.preset).toBe("api")
    expect(receipt.skillsCount).toBe(9)
    expect(fs.existsSync(receipt.logPath)).toBe(true)
    expect(fs.existsSync(receipt.docsPath)).toBe(true)

    const projectDir = path.join(tmpWorkspace, "demo-agent")
    expect(fs.realpathSync(receipt.path)).toBe(fs.realpathSync(projectDir))

    // Verify cryptographic 32-byte `APP_KEY=base64:...` in `.env`
    const dotEnvRaw = fs.readFileSync(path.join(projectDir, ".env"), "utf8")
    const keyMatch = /^APP_KEY=(base64:[A-Za-z0-9+/=]+)$/m.exec(dotEnvRaw)
    expect(keyMatch).not.toBeNull()
    expect(keyMatch![1]).not.toBe("base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    const decodedKey = decodeSingleAppKey(keyMatch![1]!)
    expect(decodedKey).not.toBeNull()
    expect(decodedKey!.byteLength).toBe(32)

    // Verify `AGENTS.md`, `CLAUDE.md` symlink, all 9 `.agents/skills/*`, and `docs-path.mjs`
    expect(fs.existsSync(path.join(projectDir, "AGENTS.md"))).toBe(true)
    expect(fs.existsSync(path.join(projectDir, "CLAUDE.md"))).toBe(true)
    expect(fs.lstatSync(path.join(projectDir, "CLAUDE.md")).isSymbolicLink()).toBe(true)
    for (const skill of REQUIRED_EFFUSE_SKILLS) {
      expect(
        fs.existsSync(path.join(projectDir, ".agents", "skills", skill, "SKILL.md")),
        `Missing skill ${skill}`
      ).toBe(true)
    }

    const docsScriptPath = path.join(
      projectDir,
      ".agents",
      "skills",
      "writing-effuse-apps",
      "scripts",
      "docs-path.mjs"
    )
    expect(fs.existsSync(docsScriptPath)).toBe(true)
    const docsScriptRun = await spawnBinary(process.execPath, [docsScriptPath, "routing"], projectDir)
    expect(docsScriptRun.code).toBe(0)
    expect(docsScriptRun.stdout.trim().endsWith("routing.md")).toBe(true)

    // Re-running into non-empty directory without `--force` emits single-line error JSON with `errorTail`
    const errRes = await spawnEffuseBin(["new", "demo-agent", "--api"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        EFFUSE_CLI_REPOSITORIES: starterTarballUrl,
        EFFUSE_CLI_LINK_NODE_MODULES: REPO_ROOT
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

  it("scaffolds `demo-fullstack --fullstack` compiling cleanly (`tsc --noEmit` 0), passing `vitest run` (0), and running all subcommands E2E", async () => {
    const newRes = await spawnEffuseBin(["new", "demo-fullstack", "--fullstack"], {
      cwd: tmpWorkspace,
      env: makeHumanBaseEnv({
        AI_AGENT: "1",
        EFFUSE_CLI_REPOSITORIES: starterTarballUrl,
        EFFUSE_CLI_LINK_NODE_MODULES: REPO_ROOT
      })
    })
    expect(newRes.code, `effuse new failed:\n${newRes.stdout}\n${newRes.stderr}`).toBe(0)
    const newReceipt = JSON.parse(newRes.stdout.trim()) as {
      readonly ok: boolean
      readonly preset: string
      readonly typechecked: boolean
    }
    expect(newReceipt.ok).toBe(true)
    expect(newReceipt.preset).toBe("fullstack")
    expect(newReceipt.typechecked).toBe(true)

    const appDir = path.join(tmpWorkspace, "demo-fullstack")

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

    // 3. `effuse route:list --json` & human table
    const routeJsonRes = await spawnEffuseBin(["route:list", "--json"], { cwd: appDir })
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
    expect(routeData.routes.some((r) => r.pattern === "/chirps/{chirp}" && r.method === "DELETE")).toBe(true)
    expect(routeData.routes.some((r) => r.pattern === "/api/v1/chirps" && r.method === "POST")).toBe(true)

    const routeHumanRes = await spawnEffuseBin(["route:list"], { cwd: appDir })
    expect(routeHumanRes.code).toBe(0)
    expect(routeHumanRes.stdout).toContain("Method")
    expect(routeHumanRes.stdout).toContain("/api/v1/chirps")

    // 4. `effuse workflow:list --json` & `effuse event:list --json`
    const wfJsonRes = await spawnEffuseBin(["workflow:list", "--json"], { cwd: appDir })
    expect(wfJsonRes.code).toBe(0)
    const wfData = JSON.parse(wfJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly workflows: ReadonlyArray<{ readonly name: string }>
    }
    expect(wfData.ok).toBe(true)
    expect(wfData.workflows).toEqual([{ name: "workspaces.onboarding" }])

    const evJsonRes = await spawnEffuseBin(["event:list", "--json"], { cwd: appDir })
    expect(evJsonRes.code).toBe(0)
    const evData = JSON.parse(evJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly count: number
    }
    expect(evData.ok).toBe(true)
    expect(evData.count).toBeGreaterThanOrEqual(10)

    // 5. `effuse migrate`, idempotent second `migrate`, `migrate:fresh`, & production guard
    const mig1 = await spawnEffuseBin(["migrate", "--json"], { cwd: appDir })
    expect(mig1.code).toBe(0)
    const mig1Data = JSON.parse(mig1.stdout.trim()) as {
      readonly ok: boolean
      readonly applied: ReadonlyArray<string>
      readonly batch: number
    }
    expect(mig1Data.ok).toBe(true)
    expect(mig1Data.applied).toEqual(["0001_create_chirps"])
    expect(mig1Data.batch).toBe(1)
    expect(fs.existsSync(path.join(appDir, "database", "database.sqlite"))).toBe(true)

    const mig2 = await spawnEffuseBin(["migrate", "--json"], { cwd: appDir })
    expect(mig2.code).toBe(0)
    const mig2Data = JSON.parse(mig2.stdout.trim()) as {
      readonly applied: ReadonlyArray<string>
    }
    expect(mig2Data.applied).toEqual([])

    const migFresh = await spawnEffuseBin(["migrate:fresh", "--json"], { cwd: appDir })
    expect(migFresh.code).toBe(0)
    const migFreshData = JSON.parse(migFresh.stdout.trim()) as {
      readonly ok: boolean
      readonly applied: ReadonlyArray<string>
    }
    expect(migFreshData.ok).toBe(true)
    expect(migFreshData.applied).toEqual(["0001_create_chirps"])

    const migProdRefused = await spawnEffuseBin(["migrate:fresh", "--json"], {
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

    // 6. `effuse docs` offline path & content resolution
    const docsPathRes = await spawnEffuseBin(["docs", "routing", "--path"], { cwd: appDir })
    expect(docsPathRes.code).toBe(0)
    expect(docsPathRes.stdout.trim().endsWith("packages/effuse/docs/routing.md")).toBe(true)

    const docsContentRes = await spawnEffuseBin(["docs", "routing"], { cwd: appDir })
    expect(docsContentRes.code).toBe(0)
    expect(docsContentRes.stdout).toContain("# Routing")

    const docsListJsonRes = await spawnEffuseBin(["docs", "--list", "--json"], { cwd: appDir })
    expect(docsListJsonRes.code).toBe(0)
    const docsListData = JSON.parse(docsListJsonRes.stdout.trim()) as {
      readonly ok: boolean
      readonly package: string
      readonly topics: ReadonlyArray<string>
    }
    expect(docsListData.ok).toBe(true)
    expect(docsListData.package).toBe("@openagentsinc/effuse")
    expect(docsListData.topics).toHaveLength(37)

    // 7. `effuse dev --once --json` live multi-process orchestration + `/up` probe + graceful SIGTERM drain
    const devOnceRes = await spawnEffuseBin(["dev", "--once", "--json"], { cwd: appDir })
    expect(devOnceRes.code, `dev --once failed:\n${devOnceRes.stdout}\n${devOnceRes.stderr}`).toBe(0)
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
