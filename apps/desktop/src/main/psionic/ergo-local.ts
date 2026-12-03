// Firm reason: 6 (Electron main-process lifecycle supervisor and binary/checkpoint resolver for local psionic-ergo-metal HTTP SSE sidecar).
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

export interface ErgoLocalResolvedPaths {
  readonly supported: boolean
  readonly binaryPath: string | null
  readonly kernelsPath: string | null
  readonly modelDir: string | null
  readonly installed: boolean
  readonly dsparkPresent: boolean
}

export function resolveErgoLocalPaths(opts: {
  readonly resourcesPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly repoRoot?: string | null | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}): ErgoLocalResolvedPaths {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? os.homedir()

  if (platform !== "darwin" || arch !== "arm64") {
    return {
      supported: false,
      binaryPath: null,
      kernelsPath: null,
      modelDir: null,
      installed: false,
      dsparkPresent: false
    }
  }

  const candidateDirs: Array<string> = []
  const envBin = env["OA_PSIONIC_ERGO_METAL_BIN"]?.trim()
  if (envBin) {
    candidateDirs.push(path.dirname(envBin))
  }
  if (opts.resourcesPath) {
    candidateDirs.push(path.join(opts.resourcesPath, "psionic", "darwin-arm64"))
    candidateDirs.push(path.join(opts.resourcesPath, "psionic"))
    candidateDirs.push(opts.resourcesPath)
  }
  candidateDirs.push(path.join(homeDir, ".openagents", "bin"))
  if (opts.repoRoot) {
    candidateDirs.push(path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", "darwin-arm64"))
    candidateDirs.push(path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", "ergo"))
    candidateDirs.push(path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", "stage-darwin-arm64"))
    candidateDirs.push(path.join(opts.repoRoot, "psionic", "build-ergo"))
    candidateDirs.push(path.join(opts.repoRoot, "psionic", "build", "stage-darwin-arm64"))
    candidateDirs.push(path.join(opts.repoRoot, "coax", "web", "build", "tools", "ergo-metal"))
  }

  let binaryPath: string | null = null
  let kernelsPath: string | null = null
  for (const dir of candidateDirs) {
    const b = envBin && path.dirname(envBin) === dir ? envBin : path.join(dir, "psionic-ergo-metal")
    const k = env["OA_PSIONIC_ERGO_KERNELS"]?.trim() || path.join(dir, "ergo-kernels.metal")
    try {
      const bStat = fs.statSync(b)
      const kStat = fs.statSync(k)
      if (bStat.isFile() && kStat.isFile() && kStat.size > 0) {
        binaryPath = b
        kernelsPath = k
        break
      }
    } catch {
      // Try next candidate directory.
    }
  }

  const explicitModelDir = env["OA_PSIONIC_ERGO_MODEL_DIR"]?.trim()
  const modelCandidates = explicitModelDir
    ? [explicitModelDir]
    : [
        path.join(homeDir, ".openagents", "models", "ergo-e32-maya-s"),
        path.join(homeDir, ".openagents", "models", "ergo-32l-e48-maya-s")
      ]

  let modelDir: string | null = null
  let dsparkPresent = false
  for (const dir of modelCandidates) {
    try {
      const hasShard0 = fs.statSync(path.join(dir, "shard-00.qpack")).isFile()
      const hasCard = fs.statSync(path.join(dir, "qz_card.json")).isFile()
      if (hasShard0 && hasCard) {
        modelDir = dir
        try {
          dsparkPresent = fs.statSync(path.join(dir, "dspark.qpack")).isFile()
        } catch {
          dsparkPresent = false
        }
        break
      }
    } catch {
      // Try next candidate directory.
    }
  }

  return {
    supported: true,
    binaryPath,
    kernelsPath,
    modelDir,
    installed: Boolean(binaryPath && kernelsPath && modelDir),
    dsparkPresent
  }
}

async function probeErgoLocalHealth(baseUrl: string): Promise<boolean> {
  const clean = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  try {
    const resp = await fetch(`${clean}/health`, {
      method: "GET",
      signal: AbortSignal.timeout(1500)
    })
    if (!resp.ok) return false
    const body = (await resp.json()) as Record<string, unknown>
    return body["ok"] === true
  } catch {
    return false
  }
}

async function pickFreeOrDefaultPort(preferred: number): Promise<number> {
  const ok = await new Promise<boolean>((resolve) => {
    const srv = net.createServer()
    srv.once("error", () => resolve(false))
    srv.listen(preferred, "127.0.0.1", () => {
      srv.close(() => resolve(true))
    })
  })
  if (ok) return preferred
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as net.AddressInfo
      const port = addr.port
      srv.close(() => resolve(port))
    })
  })
}

export class ErgoLocalSupervisor {
  private child: ChildProcess | null = null
  private activeBaseUrl: string | null = null
  private startPromise: Promise<string> | null = null
  private readonly opts: Parameters<typeof resolveErgoLocalPaths>[0] & {
    readonly logInfo?: ((msg: string) => void) | undefined
    readonly logWarn?: ((msg: string) => void) | undefined
  }

  constructor(
    opts: Parameters<typeof resolveErgoLocalPaths>[0] & {
      readonly logInfo?: ((msg: string) => void) | undefined
      readonly logWarn?: ((msg: string) => void) | undefined
    } = {}
  ) {
    this.opts = opts
  }

  resolvePaths(): ErgoLocalResolvedPaths {
    return resolveErgoLocalPaths(this.opts)
  }

  async ensureServerBaseUrl(): Promise<string> {
    const envUrl = (this.opts.env ?? process.env)["OA_PSIONIC_ERGO_LOCAL_URL"]?.trim()
    if (envUrl) {
      return envUrl.endsWith("/v1") ? envUrl : `${envUrl.replace(/\/+$/, "")}/v1`
    }
    if (this.activeBaseUrl && (await probeErgoLocalHealth(this.activeBaseUrl))) {
      return this.activeBaseUrl
    }
    // Reuse an already-running local psionic-ergo-metal on default port 8092 if healthy!
    if (!this.child && (await probeErgoLocalHealth("http://127.0.0.1:8092"))) {
      this.activeBaseUrl = "http://127.0.0.1:8092/v1"
      return this.activeBaseUrl
    }
    if (this.startPromise) {
      return await this.startPromise
    }
    this.startPromise = this.spawnAndWait().finally(() => {
      this.startPromise = null
    })
    return await this.startPromise
  }

  async restartServerBaseUrl(): Promise<string> {
    await this.dispose()
    return await this.ensureServerBaseUrl()
  }

  private async spawnAndWait(): Promise<string> {
    const resolved = this.resolvePaths()
    if (!resolved.installed || !resolved.binaryPath || !resolved.kernelsPath || !resolved.modelDir) {
      throw new Error(
        "Local Ergo E32 Maya-S runtime or checkpoint not found (expected ~/.openagents/models/ergo-e32-maya-s and psionic-ergo-metal)."
      )
    }
    const port = await pickFreeOrDefaultPort(8092)
    const baseUrl = `http://127.0.0.1:${port}/v1`
    const homeDir = this.opts.homeDir ?? os.homedir()
    const logDir = path.join(homeDir, ".openagents", "logs")
    fs.mkdirSync(logDir, { recursive: true })
    const logFd = fs.openSync(path.join(logDir, "psionic-ergo-metal.log"), "a")

    let spawnError: Error | null = null
    const proc = spawn(
      resolved.binaryPath,
      [
        "--model-dir",
        resolved.modelDir,
        "--kernels",
        resolved.kernelsPath,
        "--serve",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--spec-k",
        "7"
      ],
      {
        stdio: ["ignore", logFd, logFd]
      }
    )
    fs.closeSync(logFd)
    this.child = proc
    proc.once("error", (err) => {
      spawnError = err instanceof Error ? err : new Error(String(err))
      if (this.child === proc) {
        this.child = null
        this.activeBaseUrl = null
      }
    })
    proc.once("exit", () => {
      if (this.child === proc) {
        this.child = null
        this.activeBaseUrl = null
      }
    })
    this.opts.logInfo?.(`Spawned psionic-ergo-metal on ${baseUrl} (pid=${proc.pid ?? -1})`)

    const deadline = Date.now() + 35_000
    while (Date.now() < deadline) {
      if (spawnError !== null) {
        const err = spawnError as Error
        throw new Error(`Failed to spawn psionic-ergo-metal: ${err.message}`)
      }
      if (this.child !== proc) {
        throw new Error("psionic-ergo-metal exited before becoming healthy (check ~/.openagents/logs/psionic-ergo-metal.log).")
      }
      if (await probeErgoLocalHealth(baseUrl)) {
        this.activeBaseUrl = baseUrl
        return baseUrl
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    await this.dispose()
    throw new Error("Timed out waiting 35s for psionic-ergo-metal /health readiness.")
  }

  async dispose(): Promise<void> {
    const proc = this.child
    this.child = null
    this.activeBaseUrl = null
    if (!proc || proc.killed || proc.exitCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL")
        } catch {
          // Ignore already exited child.
        }
        resolve()
      }, 3000)
      proc.once("exit", () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        proc.kill("SIGTERM")
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
  }
}
