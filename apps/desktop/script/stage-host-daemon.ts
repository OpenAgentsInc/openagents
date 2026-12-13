// Firm reason: 5 (thin Electron packaging staging helper invoking vendor/coax/coax/web/tool.sh on apps/daemon/host.coax or staging prebuilt openagents-host #OO-03)
import type { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { DesktopTarget } from "./utils.ts"
import type { PsionicBinaryFormat } from "./stage-psionic.ts"

export function resolveHostDaemonBinaryName(target: Pick<DesktopTarget, "os">): string {
  return target.os === "win32" ? "openagents-host.exe" : "openagents-host"
}

function sha256FileHex(filePath: string): string {
  const hash = crypto.createHash("sha256")
  hash.update(fs.readFileSync(filePath))
  return hash.digest("hex")
}

function isExecutableOrNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

export function resolvePrebuiltHostDaemonPath(opts: {
  readonly repoRoot: string
  readonly target: DesktopTarget
  readonly env: NodeJS.ProcessEnv
  readonly allowRepoStageDir: boolean
}): string | null {
  const binName = resolveHostDaemonBinaryName(opts.target)
  const directBin = opts.env["OPENAGENTS_HOST_BIN"]?.trim()
  if (directBin) {
    const resolved = path.resolve(directBin)
    if (!fs.existsSync(resolved)) {
      throw new Error(`OPENAGENTS_HOST_BIN points to missing file: ${resolved}`)
    }
    return resolved
  }

  const prebuiltDir = opts.env["OA_HOST_PREBUILT_DIR"]?.trim()
  if (prebuiltDir) {
    const base = path.resolve(prebuiltDir)
    const candidates = [
      path.join(base, `${opts.target.os}-${opts.target.cpu}`, binName),
      path.join(base, `stage-${opts.target.target}`, binName),
      path.join(base, binName)
    ]
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate
    }
  }

  if (opts.allowRepoStageDir) {
    const repoCandidates = [
      path.join(opts.repoRoot, "apps", "daemon", "build", `stage-${opts.target.target}`, binName),
      path.join(opts.repoRoot, "apps", "daemon", "build", binName)
    ]
    for (const staged of repoCandidates) {
      if (fs.existsSync(staged)) return staged
    }
  }

  return null
}

function resolveCoaxToolShPath(repoRoot: string): string | null {
  const candidates = [
    path.join(repoRoot, "vendor", "coax", "coax", "web", "tool.sh"),
    path.join(repoRoot, "vendor", "coax", "coax", "coax", "web", "tool.sh"),
    path.join(repoRoot, "coax", "web", "tool.sh")
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

function resolveFallbackCoaxBin(repoRoot: string, env: NodeJS.ProcessEnv): string | null {
  const envCoax = env["COAX"]?.trim()
  if (envCoax && isExecutableOrNonEmptyFile(envCoax)) {
    return path.resolve(envCoax)
  }
  const candidates = [
    path.join(repoRoot, "vendor", "coax", "coax", "bin", "coax"),
    path.join(repoRoot, "vendor", "coax", "coax", "coax", "bin", "coax"),
    path.join(repoRoot, "coax", "bin", "coax")
  ]
  for (const candidate of candidates) {
    if (isExecutableOrNonEmptyFile(candidate)) return candidate
  }
  return null
}

export function stageHostDaemonIfPossible(opts: {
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
  if (opts.env["OA_SKIP_HOST_DAEMON"] === "1" || !opts.binaryFormat) return false

  const hostMatches =
    opts.target.os === opts.hostPlatform && opts.hostArch === opts.target.cpu

  const prebuiltSrc = resolvePrebuiltHostDaemonPath({
    repoRoot: opts.repoRoot,
    target: opts.target,
    env: opts.env,
    allowRepoStageDir: opts.allowRepoStageDir ?? (!hostMatches && !opts.prebuiltOnly)
  })

  let srcBin: string | null = prebuiltSrc
  if (!srcBin) {
    if (opts.prebuiltOnly || !hostMatches) return false
    if (opts.target.os !== "darwin" && opts.target.os !== "linux") return false

    const hostCoax = path.join(opts.repoRoot, "apps", "daemon", "host.coax")
    const toolSh = resolveCoaxToolShPath(opts.repoRoot)
    const coaxBin = opts.coaxBin ?? resolveFallbackCoaxBin(opts.repoRoot, opts.env)
    if (!fs.existsSync(hostCoax) || !toolSh || !coaxBin || !fs.existsSync(coaxBin)) {
      return false
    }

    const coaxHash = sha256FileHex(coaxBin)
    opts.execFileSyncFn("bash", [toolSh, hostCoax], {
      cwd: opts.repoRoot,
      env: {
        ...opts.env,
        COAX_TOOL_BUILD_ONLY: "1",
        COAX: coaxBin
      },
      stdio: "inherit"
    })

    const toolsOutDir = path.join(path.dirname(toolSh), "build", "tools")
    const exactBuilt = path.join(toolsOutDir, `host-${coaxHash}`)
    if (fs.existsSync(exactBuilt)) {
      srcBin = exactBuilt
    } else if (fs.existsSync(toolsOutDir)) {
      const fallbackEntry = fs
        .readdirSync(toolsOutDir)
        .filter((name) => name.startsWith("host-") && !name.endsWith(".sources") && !name.endsWith(".entry"))
        .map((name) => path.join(toolsOutDir, name))
        .filter((p) => isExecutableOrNonEmptyFile(p))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
      if (fallbackEntry) {
        srcBin = fallbackEntry
      }
    }
  }

  if (!srcBin || !fs.existsSync(srcBin)) return false

  const binName = resolveHostDaemonBinaryName(opts.target)
  const destBin = path.join(opts.stagingDir, binName)
  fs.copyFileSync(srcBin, destBin)
  if (opts.target.os !== "win32") {
    fs.chmodSync(destBin, 0o755)
  }
  opts.validateBinary(destBin, opts.binaryFormat)
  if (!opts.stagedFiles.includes(binName)) {
    opts.stagedFiles.push(binName)
  }
  return true
}
