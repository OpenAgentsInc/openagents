/**
 * Layer 2 — Local Psionic Metal sidecar discovery & on-demand launcher.
 *
 * Discovers installed Psionic servers in `~/.openagents/bin/` and models in
 * `~/.openagents/models/` (`psionic-qwen4-serve` + Qwen4-35B-A3B,
 * `psionic-inkling-serve` + Inkling-2-Mini) and launches them cleanly on demand.
 */
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface InstalledLocalPsionicModel {
  readonly id: string
  readonly label: string
  readonly binaryPath: string
  readonly kernelsPath: string | undefined
  readonly modelPath: string
  readonly mtpPath: string | undefined
  readonly mmprojPath: string | undefined
  readonly port: number
  readonly kind: "qwen4" | "inkling"
}

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function findFirstGguf(dir: string, excludePrefixes: ReadonlyArray<string>): string | undefined {
  try {
    const entries = fs.readdirSync(dir)
    for (const name of entries) {
      if (!name.endsWith(".gguf")) continue
      const lower = name.toLowerCase()
      if (excludePrefixes.some((p) => lower.startsWith(p))) continue
      const full = path.join(dir, name)
      if (fs.statSync(full).isFile() && fs.statSync(full).size > 0) {
        return full
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

function existingFile(filePath: string): string | undefined {
  try {
    return fs.statSync(filePath).isFile() && fs.statSync(filePath).size > 0 ? filePath : undefined
  } catch {
    return undefined
  }
}

/**
 * Discover installed local Psionic Metal models ready to boot on demand.
 */
export function discoverInstalledLocalPsionicModels(
  homeDir: string = os.homedir()
): ReadonlyArray<InstalledLocalPsionicModel> {
  const binDir = path.join(homeDir, ".openagents", "bin")
  const modelsDir = path.join(homeDir, ".openagents", "models")
  const found: Array<InstalledLocalPsionicModel> = []

  const qwen4Bin = path.join(binDir, "psionic-qwen4-serve")
  const qwen4Dir = path.join(modelsDir, "qwen4-35b-a3b")
  const qwen4Model = findFirstGguf(qwen4Dir, ["mtp-", "mmproj-"])
  if (isExecutableFile(qwen4Bin) && qwen4Model) {
    found.push({
      id: "local/psionic-qwen4-35b-a3b",
      label: "Qwen4 35B-A3B (Local Psionic Metal)",
      binaryPath: qwen4Bin,
      kernelsPath: existingFile(path.join(binDir, "qwen4-kernels.metal")),
      modelPath: qwen4Model,
      mtpPath: existingFile(path.join(qwen4Dir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf")),
      mmprojPath: existingFile(path.join(qwen4Dir, "mmproj-Qwen4-35B-A3B-BF16.gguf")),
      port: 8093,
      kind: "qwen4"
    })
  }

  const inklingBin = path.join(binDir, "psionic-inkling-serve")
  const inklingDir = path.join(modelsDir, "inkling-2-mini")
  const inklingModel = findFirstGguf(inklingDir, ["mtp-", "mmproj-"])
  if (isExecutableFile(inklingBin) && inklingModel) {
    found.push({
      id: "local/psionic-inkling-2-mini",
      label: "Inkling 2 Mini (Local Psionic Metal)",
      binaryPath: inklingBin,
      kernelsPath: existingFile(path.join(binDir, "inkling-kernels.metal")),
      modelPath: inklingModel,
      mtpPath: undefined,
      mmprojPath: undefined,
      port: 18794,
      kind: "inkling"
    })
  }

  return found
}

const managedChildren = new Map<string, ChildProcess>()

async function isServerHealthy(port: number, fetchImpl: typeof fetch): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/health`, { signal: controller.signal })
    if (res.ok) return true
    const models = await fetchImpl(`http://127.0.0.1:${port}/v1/models`, {
      signal: controller.signal
    })
    return models.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ensure a discovered local Psionic Metal server is running and healthy on its loopback port.
 * Spawns detached with logs in `~/.openagents/psionic-code/logs/` so the warm Metal server
 * stays loaded across `psi` restarts and reconnects in milliseconds.
 */
export async function ensureLocalPsionicServer(
  spec: InstalledLocalPsionicModel,
  options: {
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly homeDir?: string | undefined
  } = {}
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const homeDir = options.homeDir ?? os.homedir()
  const baseUrl = `http://127.0.0.1:${spec.port}/v1`
  if (await isServerHealthy(spec.port, fetchImpl)) {
    return baseUrl
  }

  const args: Array<string> = [
    "--model",
    spec.modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(spec.port)
  ]
  if (spec.kernelsPath) {
    args.push("--kernels", spec.kernelsPath)
  }
  if (spec.kind === "qwen4") {
    if (spec.mtpPath) args.push("--mtp", spec.mtpPath)
    if (spec.mmprojPath) args.push("--mmproj", spec.mmprojPath)
    args.push("--auto-prefix-cache")
  } else {
    args.push("--idle-exit-s", "600")
  }

  const logDir = path.join(homeDir, ".openagents", "psionic-code", "logs")
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 })
  const logPath = path.join(logDir, `${spec.kind}.log`)
  const logFd = fs.openSync(logPath, "w")

  options.onProgress?.(`Booting ${spec.label} on 127.0.0.1:${spec.port}…`)
  let child: ChildProcess
  try {
    child = spawn(spec.binaryPath, args, {
      detached: true,
      stdio: ["ignore", "ignore", logFd]
    })
  } finally {
    fs.closeSync(logFd)
  }
  managedChildren.set(spec.id, child)

  const readLogTail = (): string => {
    try {
      return fs.readFileSync(logPath, "utf8").slice(-400).trim()
    } catch {
      return ""
    }
  }

  const deadline = Date.now() + (options.timeoutMs ?? 60_000)
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      managedChildren.delete(spec.id)
      const tail = readLogTail()
      throw new Error(`${spec.label} exited with code ${child.exitCode}${tail ? `: ${tail}` : ""}`)
    }
    if (await isServerHealthy(spec.port, fetchImpl)) {
      child.unref()
      return baseUrl
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 350)
    })
  }

  child.kill("SIGTERM")
  managedChildren.delete(spec.id)
  throw new Error(`Timed out waiting for ${spec.label} on 127.0.0.1:${spec.port}`)
}

export function stopManagedPsionicServers(): void {
  for (const child of managedChildren.values()) {
    if (child.exitCode === null) {
      child.kill("SIGTERM")
    }
  }
  managedChildren.clear()
}
