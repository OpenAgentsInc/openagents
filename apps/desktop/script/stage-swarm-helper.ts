// Firm reason: 5 (thin Electron packaging staging helper invoking runtime/local/swarm-build.sh for openagents-swarm #14369)
import type { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { DesktopTarget } from "./utils.ts"
import type { PsionicBinaryFormat } from "./stage-psionic.ts"

export function stageSwarmHelperIfPossible(opts: {
  readonly repoRoot: string
  readonly stagingDir: string
  readonly target: DesktopTarget
  readonly binaryFormat: PsionicBinaryFormat | null
  readonly hostPlatform: NodeJS.Platform
  readonly hostArch: string
  readonly env: NodeJS.ProcessEnv
  readonly coaxBin?: string | undefined
  readonly execFileSyncFn: typeof execFileSync
  readonly validateBinary: (filePath: string, expectedFormat: PsionicBinaryFormat) => void
  readonly stagedFiles: string[]
}): void {
  const swarmScript = path.join(opts.repoRoot, "runtime", "local", "swarm-build.sh")
  if (!fs.existsSync(swarmScript) || !opts.binaryFormat) return
  const hostMatches =
    (opts.target.os === "darwin" && opts.hostPlatform === "darwin" && opts.hostArch === opts.target.cpu) ||
    (opts.target.os === "linux" && opts.hostPlatform === "linux" && opts.hostArch === opts.target.cpu)
  if (!hostMatches) return
  const binName = "openagents-swarm"
  const buildDir = path.join(opts.repoRoot, "runtime", "local", "build", `stage-${opts.target.target}`)
  fs.mkdirSync(buildDir, { recursive: true })
  opts.execFileSyncFn("bash", [swarmScript, buildDir], {
    cwd: opts.repoRoot,
    env: {
      ...opts.env,
      ...(opts.coaxBin ? { COAX: opts.coaxBin } : {})
    },
    stdio: "inherit"
  })
  const srcBin = path.join(buildDir, binName)
  if (fs.existsSync(srcBin)) {
    const destBin = path.join(opts.stagingDir, binName)
    fs.copyFileSync(srcBin, destBin)
    fs.chmodSync(destBin, 0o755)
    opts.validateBinary(destBin, opts.binaryFormat)
    if (!opts.stagedFiles.includes(binName)) {
      opts.stagedFiles.push(binName)
    }
  }
}
