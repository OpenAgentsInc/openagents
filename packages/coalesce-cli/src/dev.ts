/**
 * `coalesce dev` Concurrent Process Orchestrator (`@openagentsinc/coalesce-cli/dev`).
 *
 * Delegates HTTP server, queue/workflow worker, and Vite Plus HMR orchestration to
 * `@openagentsinc/effuse-cli` while attaching Coalesce's `.coax` -> `.wgsl` shader watch.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  type CliSession,
  type DevProcessSpec,
  planDevProcesses as planEffuseDevProcesses,
  runDevCommand as runEffuseDevCommand,
  runInternalServe,
  runInternalWorker
} from "@openagentsinc/effuse-cli"

export { type DevProcessSpec, runInternalServe, runInternalWorker }

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const CLI_BIN_MJS = path.resolve(__dirname, "../bin/coalesce.mjs")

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

function buildShaderWatchProcess(projectRoot: string): DevProcessSpec {
  const coaxBin = findCoaxCompiler(projectRoot)
  const shaders = findCoaxShaders(projectRoot)
  return {
    name: "shader",
    command: coaxBin ?? "coax",
    args: ["wgsl", "--watch", ...shaders],
    enabled: Boolean(coaxBin && shaders.length > 0),
    reason:
      coaxBin && shaders.length > 0
        ? `Watching ${shaders.length} .coax shader(s)`
        : "Skipped (no .coax shaders present)"
  }
}

export function planDevProcesses(params: {
  readonly projectRoot: string
  readonly host: string
  readonly port: number
  readonly vitePort: number
}): ReadonlyArray<DevProcessSpec> {
  return planEffuseDevProcesses({
    ...params,
    cliBinPath: CLI_BIN_MJS,
    extraProcesses: [buildShaderWatchProcess(params.projectRoot)]
  })
}

export async function runDevCommand(params: {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly session: CliSession
}): Promise<number> {
  return runEffuseDevCommand({
    ...params,
    cliBinPath: CLI_BIN_MJS,
    extraProcesses: (projectRoot) => [buildShaderWatchProcess(projectRoot)]
  })
}
