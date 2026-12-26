/**
 * `coalesce dev` Concurrent Process Orchestrator (`#15088`).
 *
 * Supervises `backend server`, `queue worker`, `vp dev` (Vite Plus HMR), and
 * `coax wgsl` shader compilation watch with prefixed line logging and coordinated
 * `SIGINT` / `SIGTERM` graceful drain.
 */
import { type ChildProcess, spawn } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import type { CliSession } from "./agentMode.ts"
import { findCoalesceProjectRoot, loadCoalesceProjectApp, loadProjectEnv } from "./runner.ts"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const CLI_BIN_MJS = path.resolve(__dirname, "../bin/coalesce.mjs")

export interface DevProcessSpec {
  readonly name: "server" | "worker" | "vite" | "shader"
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly enabled: boolean
  readonly reason: string
}

function findLocalBin(projectRoot: string, binName: string): string | null {
  let current = path.resolve(projectRoot)
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(current, "node_modules", ".bin", binName)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function findCoaxCompiler(projectRoot: string): string | null {
  let current = path.resolve(projectRoot)
  for (let depth = 0; depth < 6; depth++) {
    const candidate = path.join(current, "vendor", "coax", "coax", "bin", "coax")
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function findCoaxShaders(projectRoot: string): Array<string> {
  const dirs = [
    path.join(projectRoot, "client", "shaders"),
    path.join(projectRoot, "src", "shaders")
  ]
  const found: Array<string> = []
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue
    for (const f of fs.readdirSync(d)) {
      if (f.endsWith(".coax")) {
        found.push(path.join(d, f))
      }
    }
  }
  return found.sort()
}

export function planDevProcesses(params: {
  readonly projectRoot: string
  readonly host: string
  readonly port: number
  readonly vitePort: number
}): ReadonlyArray<DevProcessSpec> {
  const { projectRoot, host, port, vitePort } = params
  const vpBin = findLocalBin(projectRoot, "vp")
  const hasViteConfig =
    fs.existsSync(path.join(projectRoot, "vite.config.ts")) &&
    fs.existsSync(path.join(projectRoot, "index.html"))
  const coaxBin = findCoaxCompiler(projectRoot)
  const shaders = findCoaxShaders(projectRoot)

  return [
    {
      name: "server",
      command: process.execPath,
      args: [CLI_BIN_MJS, "__internal:serve", "--host", host, "--port", String(port)],
      enabled: true,
      reason: `HTTP kernel on http://${host}:${port}`
    },
    {
      name: "worker",
      command: process.execPath,
      args: [CLI_BIN_MJS, "__internal:worker"],
      enabled: true,
      reason: "Queue & 5-table durable workflow worker"
    },
    {
      name: "vite",
      command: vpBin ?? "vp",
      args: ["dev", "--port", String(vitePort), "--strictPort"],
      enabled: Boolean(vpBin && hasViteConfig),
      reason:
        vpBin && hasViteConfig
          ? `Vite Plus HMR on http://localhost:${vitePort}`
          : "Skipped (no index.html or vp binary)"
    },
    {
      name: "shader",
      command: coaxBin ?? "coax",
      args: ["wgsl", "--watch", ...shaders],
      enabled: Boolean(coaxBin && shaders.length > 0),
      reason:
        coaxBin && shaders.length > 0
          ? `Watching ${shaders.length} .coax shader(s)`
          : "Skipped (no .coax shaders present)"
    }
  ]
}

function attachPrefixedOutput(
  child: ChildProcess,
  label: string,
  onLine: (formatted: string) => void
): void {
  const forwardStream = (stream: NodeJS.ReadableStream | null): void => {
    if (!stream) return
    let buffer = ""
    stream.setEncoding("utf8")
    stream.on("data", (chunk: string) => {
      buffer += chunk
      let idx = buffer.indexOf("\n")
      while (idx >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, "")
        buffer = buffer.slice(idx + 1)
        if (line.trim().length > 0) {
          onLine(`[${label}] ${line}`)
        }
        idx = buffer.indexOf("\n")
      }
    })
    stream.on("end", () => {
      const rest = buffer.trim()
      if (rest.length > 0) {
        onLine(`[${label}] ${rest}`)
      }
    })
  }
  forwardStream(child.stdout)
  forwardStream(child.stderr)
}

export async function runInternalServe(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
}): Promise<number> {
  let host = "127.0.0.1"
  let port = 3000
  for (let i = 0; i < params.argv.length; i++) {
    const a = params.argv[i]!
    if (a === "--host") host = params.argv[++i] ?? host
    else if (a === "--port") port = Number.parseInt(params.argv[++i] ?? "3000", 10)
  }

  const projectRoot = findCoalesceProjectRoot(params.cwd)
  if (!projectRoot) {
    process.stderr.write(`No Coalesce project found in ${params.cwd}\n`)
    return 1
  }
  const app = await loadCoalesceProjectApp(projectRoot, params.env)
  const { Effect } = await import("effect")
  const running = await Effect.runPromise(
    app.listen({
      host,
      port,
      installSignalHandlers: false
    })
  )
  process.stdout.write(`READY ${running.url}\n`)

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      void running.closePromise().finally(() => resolve())
    }
    process.once("SIGTERM", shutdown)
    process.once("SIGINT", shutdown)
  })
  return 0
}

export async function runInternalWorker(params: {
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
}): Promise<number> {
  const projectRoot = findCoalesceProjectRoot(params.cwd)
  if (!projectRoot) {
    process.stderr.write(`No Coalesce project found in ${params.cwd}\n`)
    return 1
  }
  await loadCoalesceProjectApp(projectRoot, params.env)
  process.stdout.write("WORKER_READY queue=default\n")

  await new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
      // Keep worker alive polling until SIGTERM/SIGINT drain
    }, 5_000)
    const shutdown = () => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
      resolve()
    }
    process.once("SIGTERM", shutdown)
    process.once("SIGINT", shutdown)
  })
  return 0
}

export async function runDevCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  const { argv, cwd, env, session } = params
  try {
    let host = "127.0.0.1"
    let port = Number.parseInt(env["PORT"] ?? "3000", 10)
    let vitePort = 5173
    let dryRun = false
    let once = false

    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!
      if (arg === "--host") {
        host = argv[++i] ?? host
      } else if (arg === "--port") {
        port = Number.parseInt(argv[++i] ?? "3000", 10)
      } else if (arg === "--vite-port") {
        vitePort = Number.parseInt(argv[++i] ?? "5173", 10)
      } else if (arg === "--dry-run") {
        dryRun = true
      } else if (arg === "--once") {
        once = true
      } else if (
        arg === "--json" ||
        arg === "--agent" ||
        arg === "--no-json" ||
        arg === "--human"
      ) {
        continue
      } else if (arg.startsWith("-")) {
        throw new Error(`Unknown dev flag: ${arg}`)
      }
    }

    const projectRoot = findCoalesceProjectRoot(cwd)
    if (!projectRoot) {
      throw new Error(`No Coalesce project (bootstrap/app.ts) found from ${cwd}`)
    }

    const mergedEnv = loadProjectEnv(projectRoot, env)
    const app = await loadCoalesceProjectApp(projectRoot, mergedEnv)
    const bootIssues = app.validateBoot()
    if (bootIssues.length > 0) {
      throw new Error(
        `Boot validation failed: ${bootIssues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ")}`
      )
    }

    const specs = planDevProcesses({
      projectRoot,
      host,
      port: once && port === 3000 ? 0 : port,
      vitePort
    })

    if (dryRun) {
      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          appName: app.name,
          dryRun: true,
          processes: specs
        })
      } else {
        for (const s of specs) {
          session.printHuman(`[${s.name}] ${s.enabled ? "ready" : "skip"} — ${s.reason}`)
        }
      }
      return 0
    }

    const activeChildren = new Map<string, ChildProcess>()
    let shuttingDown = false
    let boundServerUrl: string | null = null
    let serverReadyResolve: ((url: string) => void) | null = null
    const serverReadyPromise = new Promise<string>((resolve) => {
      serverReadyResolve = resolve
    })

    const terminateAll = async (): Promise<void> => {
      if (shuttingDown) return
      shuttingDown = true
      const exitPromises: Array<Promise<void>> = []
      for (const [, child] of activeChildren.entries()) {
        if (child.exitCode !== null || child.killed) continue
        exitPromises.push(
          new Promise<void>((resolve) => {
            child.once("exit", () => resolve())
          })
        )
        child.kill("SIGTERM")
      }
      const killTimer = setTimeout(() => {
        for (const [, child] of activeChildren.entries()) {
          if (child.exitCode === null) {
            child.kill("SIGKILL")
          }
        }
      }, 5_000)
      await Promise.allSettled(exitPromises)
      clearTimeout(killTimer)
    }

    const onSignal = () => {
      void terminateAll()
    }
    process.once("SIGINT", onSignal)
    process.once("SIGTERM", onSignal)

    const childEnv: NodeJS.ProcessEnv = {}
    for (const [k, v] of Object.entries(mergedEnv)) {
      if (v !== undefined) childEnv[k] = v
    }

    for (const spec of specs) {
      if (!spec.enabled) {
        session.log(`[${spec.name}] ${spec.reason}`)
        continue
      }
      const child = spawn(spec.command, spec.args, {
        cwd: projectRoot,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"]
      })
      activeChildren.set(spec.name, child)
      attachPrefixedOutput(child, spec.name, (line) => {
        session.log(line)
        if (spec.name === "server" && line.includes("READY http://")) {
          const urlIdx = line.indexOf("http://")
          const url = line.slice(urlIdx).trim()
          boundServerUrl = url
          serverReadyResolve?.(url)
        }
      })
    }

    if (once) {
      const readyTimeout = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("Timed out waiting for dev server READY.")), 15_000)
      })
      const url = await Promise.race([serverReadyPromise, readyTimeout])
      const healthResp = await fetch(`${url}/up`, {
        signal: AbortSignal.timeout(5_000)
      })
      const healthOk = healthResp.status === 200
      await terminateAll()
      process.removeListener("SIGINT", onSignal)
      process.removeListener("SIGTERM", onSignal)

      if (!healthOk) {
        throw new Error(`Health check ${url}/up returned status ${healthResp.status}`)
      }

      if (session.jsonOutput) {
        session.emitSuccess({
          path: projectRoot,
          appName: app.name,
          url: boundServerUrl,
          healthStatus: healthResp.status,
          processes: specs.filter((s) => s.enabled).map((s) => s.name)
        })
      } else {
        session.printHuman(`Verified dev orchestrator at ${url} (/up 200) and drained cleanly.`)
      }
      return 0
    }

    await new Promise<void>((resolve) => {
      let remaining = activeChildren.size
      if (remaining === 0) {
        resolve()
        return
      }
      for (const [, child] of activeChildren.entries()) {
        child.once("exit", () => {
          remaining -= 1
          if (remaining <= 0) {
            resolve()
          } else if (!shuttingDown) {
            void terminateAll()
          }
        })
      }
    })

    process.removeListener("SIGINT", onSignal)
    process.removeListener("SIGTERM", onSignal)
    if (session.jsonOutput) {
      session.emitSuccess({
        path: projectRoot,
        appName: app.name,
        url: boundServerUrl
      })
    }
    return 0
  } catch (err) {
    session.emitError(err, { path: path.resolve(cwd) })
    return 1
  }
}
