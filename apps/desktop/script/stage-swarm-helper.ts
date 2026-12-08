// Firm reason: 5 (thin Electron packaging staging helper invoking runtime/local/swarm-build.sh or staging prebuilt cross-compiled openagents-swarm #14369)
import type { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { DesktopTarget } from "./utils.ts"
import type { PsionicBinaryFormat } from "./stage-psionic.ts"

const BIN_NAME = "openagents-swarm"

export function resolvePrebuiltSwarmHelperPath(opts: {
  readonly repoRoot: string
  readonly target: DesktopTarget
  readonly env: NodeJS.ProcessEnv
  readonly allowRepoStageDir: boolean
}): string | null {
  const directBin = opts.env["OA_SWARM_HELPER_BIN"]?.trim()
  if (directBin) {
    const resolved = path.resolve(directBin)
    if (!fs.existsSync(resolved)) {
      throw new Error(`OA_SWARM_HELPER_BIN points to missing file: ${resolved}`)
    }
    return resolved
  }

  const prebuiltDir = opts.env["OA_SWARM_PREBUILT_DIR"]?.trim()
  if (prebuiltDir) {
    const base = path.resolve(prebuiltDir)
    const candidates = [
      path.join(base, `${opts.target.os}-${opts.target.cpu}`, BIN_NAME),
      path.join(base, `stage-${opts.target.target}`, BIN_NAME),
      path.join(base, BIN_NAME)
    ]
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate
    }
  }

  if (opts.allowRepoStageDir) {
    const staged = path.join(
      opts.repoRoot,
      "runtime",
      "local",
      "build",
      `stage-${opts.target.target}`,
      BIN_NAME
    )
    if (fs.existsSync(staged)) return staged
  }

  return null
}

export function stageSwarmHelperIfPossible(opts: {
  readonly repoRoot: string
  readonly stagingDir: string
  readonly target: DesktopTarget
  readonly binaryFormat: PsionicBinaryFormat | null
  readonly hostPlatform: NodeJS.Platform
  readonly hostArch: string
  readonly env: NodeJS.ProcessEnv
  readonly coaxBin?: string | undefined
  readonly prebuiltOnly?: boolean | undefined
  readonly allowRepoStageDir?: boolean | undefined
  readonly execFileSyncFn: typeof execFileSync
  readonly validateBinary: (filePath: string, expectedFormat: PsionicBinaryFormat) => void
  readonly stagedFiles: string[]
}): boolean {
  if (opts.env["OA_SKIP_SWARM"] === "1" || !opts.binaryFormat) return false
  if (opts.target.os !== "darwin" && opts.target.os !== "linux") return false

  const hostMatches =
    (opts.target.os === "darwin" && opts.hostPlatform === "darwin" && opts.hostArch === opts.target.cpu) ||
    (opts.target.os === "linux" && opts.hostPlatform === "linux" && opts.hostArch === opts.target.cpu)

  const prebuiltSrc = resolvePrebuiltSwarmHelperPath({
    repoRoot: opts.repoRoot,
    target: opts.target,
    env: opts.env,
    allowRepoStageDir: opts.allowRepoStageDir ?? (!hostMatches && !opts.prebuiltOnly)
  })

  let srcBin: string | null = prebuiltSrc
  if (!srcBin) {
    if (opts.prebuiltOnly || !hostMatches) return false
    const swarmScript = path.join(opts.repoRoot, "runtime", "local", "swarm-build.sh")
    if (!fs.existsSync(swarmScript)) return false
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
    const builtBin = path.join(buildDir, BIN_NAME)
    if (fs.existsSync(builtBin)) {
      srcBin = builtBin
    }
  }

  if (!srcBin || !fs.existsSync(srcBin)) return false

  const destBin = path.join(opts.stagingDir, BIN_NAME)
  fs.copyFileSync(srcBin, destBin)
  fs.chmodSync(destBin, 0o755)
  opts.validateBinary(destBin, opts.binaryFormat)
  if (!opts.stagedFiles.includes(BIN_NAME)) {
    opts.stagedFiles.push(BIN_NAME)
  }
  return true
}
