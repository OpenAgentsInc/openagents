// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Local Psionic Ergo E32 Maya-S (`psionic-ergo-metal`) binary/checkpoint resolver and
 * HTTP SSE sidecar supervisor backed by `HttpSidecarSupervisor` (#14325).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { HttpSidecarSupervisor } from "./HttpSidecarSupervisor.ts"
import { SidecarSpawnError } from "./sidecarErrors.ts"

export interface ErgoLocalResolvedPaths {
  readonly supported: boolean
  readonly binaryPath: string | null
  readonly kernelsPath: string | null
  readonly modelDir: string | null
  readonly installed: boolean
  readonly dsparkPresent: boolean
}

export interface ErgoLocalPathOptions {
  readonly resourcesPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly repoRoot?: string | null | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}

export interface ErgoLocalSupervisorOptions extends ErgoLocalPathOptions {
  readonly logInfo?: ((msg: string) => void) | undefined
  readonly logWarn?: ((msg: string) => void) | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly defaultPort?: number | undefined
  readonly healthPollMs?: number | undefined
  readonly bootTimeoutMs?: number | undefined
  readonly stopTimeoutMs?: number | undefined
  readonly spawnCommand?:
    | { readonly command: string; readonly prefixArgs?: readonly string[] | undefined }
    | undefined
}

export const DEFAULT_ERGO_LOCAL_PORT = 8092

export function resolveErgoLocalPaths(opts: ErgoLocalPathOptions): ErgoLocalResolvedPaths {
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
    candidateDirs.push(
      path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", "darwin-arm64")
    )
    candidateDirs.push(path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", "ergo"))
    candidateDirs.push(
      path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", "stage-darwin-arm64")
    )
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

function parseErgoLocalHealthPayload(raw: unknown): { readonly ok: true } | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  return (raw as Record<string, unknown>)["ok"] === true ? { ok: true } : null
}

export class ErgoLocalSupervisor {
  private activeBaseUrl: string | null = null
  private readonly defaultPort: number
  private readonly opts: ErgoLocalSupervisorOptions
  private readonly httpSupervisor: HttpSidecarSupervisor<{ readonly ok: true }>

  constructor(opts: ErgoLocalSupervisorOptions = {}) {
    this.opts = opts
    this.defaultPort = opts.defaultPort ?? DEFAULT_ERGO_LOCAL_PORT
    this.httpSupervisor = new HttpSidecarSupervisor<{ readonly ok: true }>({
      name: "psionic-ergo-metal",
      parseHealth: parseErgoLocalHealthPayload,
      fetchFn: opts.fetchFn,
      platform: opts.platform ?? process.platform,
      defaultPort: this.defaultPort,
      allowEphemeralPortFallback: true,
      healthPollMs: opts.healthPollMs ?? 250,
      bootTimeoutMs: opts.bootTimeoutMs ?? 35_000,
      stopTimeoutMs: opts.stopTimeoutMs ?? 3_000
    })
  }

  resolvePaths(): ErgoLocalResolvedPaths {
    return resolveErgoLocalPaths(this.opts)
  }

  async ensureServerBaseUrl(): Promise<string> {
    const envUrl = (this.opts.env ?? process.env)["OA_PSIONIC_ERGO_LOCAL_URL"]?.trim()
    if (envUrl) {
      return envUrl.endsWith("/v1") ? envUrl : `${envUrl.replace(/\/+$/, "")}/v1`
    }
    if (this.activeBaseUrl && (await this.httpSupervisor.probeHealth(this.activeBaseUrl))) {
      return this.activeBaseUrl
    }
    // Reuse an already-running local psionic-ergo-metal on default port if healthy.
    if (
      !this.httpSupervisor.childProcess &&
      (await this.httpSupervisor.probeHealth(this.defaultPort))
    ) {
      this.activeBaseUrl = `http://127.0.0.1:${this.defaultPort}/v1`
      return this.activeBaseUrl
    }
    return await this.httpSupervisor.runSingleFlight("ergo-local", () => this.spawnAndWait())
  }

  async restartServerBaseUrl(): Promise<string> {
    await this.dispose()
    return await this.ensureServerBaseUrl()
  }

  private async spawnAndWait(): Promise<string> {
    const resolved = this.resolvePaths()
    if (
      !this.opts.spawnCommand &&
      (!resolved.installed || !resolved.binaryPath || !resolved.kernelsPath || !resolved.modelDir)
    ) {
      throw new Error(
        "Local Ergo E32 Maya-S runtime or checkpoint not found (expected ~/.openagents/models/ergo-e32-maya-s and psionic-ergo-metal)."
      )
    }

    const port = await this.httpSupervisor.findFreePort(this.defaultPort)
    const baseUrl = `http://127.0.0.1:${port}/v1`
    const homeDir = this.opts.homeDir ?? os.homedir()
    const logFilePath = path.join(homeDir, ".openagents", "logs", "psionic-ergo-metal.log")

    const command = this.opts.spawnCommand ? this.opts.spawnCommand.command : resolved.binaryPath!
    const prefixArgs = this.opts.spawnCommand?.prefixArgs ?? []
    const serverArgs = [
      "--model-dir",
      resolved.modelDir ?? "",
      "--kernels",
      resolved.kernelsPath ?? "",
      "--serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--spec-k",
      "7"
    ]

    await this.httpSupervisor.spawnAndWaitForHealth({
      command,
      args: [...prefixArgs, ...serverArgs],
      port,
      logFilePath,
      ...(this.opts.env ? { env: this.opts.env } : {}),
      logTailLines: 5,
      onSpawned: (proc) => {
        this.opts.logInfo?.(`Spawned psionic-ergo-metal on ${baseUrl} (pid=${proc.pid ?? -1})`)
      },
      onExitAfterReady: () => {
        this.activeBaseUrl = null
      }
    })

    this.activeBaseUrl = baseUrl
    return baseUrl
  }

  async dispose(): Promise<void> {
    this.activeBaseUrl = null
    await this.httpSupervisor.stopProcess()
  }

  readonly ensureServerBaseUrlEffect = Effect.fn("ErgoLocalSupervisor.ensureServerBaseUrl")(
    function* (this: ErgoLocalSupervisor) {
      return yield* Effect.tryPromise({
        try: () => this.ensureServerBaseUrl(),
      catch: (err) =>
        new SidecarSpawnError({
          sidecarName: "psionic-ergo-metal",
          command: "psionic-ergo-metal",
          message: err instanceof Error ? err.message : String(err),
          cause: err
        })
    })
  })

  readonly disposeEffect = Effect.fn("ErgoLocalSupervisor.dispose")(function* (
    this: ErgoLocalSupervisor
  ) {
    yield* Effect.tryPromise({
      try: () => this.dispose(),
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((reason) =>
        Effect.logDebug("ErgoLocalSupervisor.dispose ignored teardown error", {
          reason
        })
      )
    )
  })
}

export class ErgoLocalSupervisorService extends Context.Service<
  ErgoLocalSupervisorService,
  ErgoLocalSupervisor
>()("@openagentsinc/agent/ErgoLocalSupervisorService") {}

/**
 * Builds a scoped Effect `Layer` providing `ErgoLocalSupervisorService`,
 * automatically stopping `psionic-ergo-metal` when the enclosing `Scope` closes.
 */
export const makeErgoLocalSupervisorLayer = (
  opts: ErgoLocalSupervisorOptions = {}
): Layer.Layer<ErgoLocalSupervisorService> =>
  Layer.effect(
    ErgoLocalSupervisorService,
    Effect.acquireRelease(
      Effect.sync(() => new ErgoLocalSupervisor(opts)),
      (supervisor) => supervisor.disposeEffect()
    )
  )
