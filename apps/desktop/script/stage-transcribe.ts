// Firm reason: 5 (thin Electron packaging staging helper for Psionic Cohere Transcribe 2 sidecar #14454; holds no product logic)
import type { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { PsionicBinaryFormat, PsionicStagePlan } from "./stage-psionic.ts"
import type { DesktopTarget } from "./utils.ts"

export function resolveTranscribeStagePlan(target: DesktopTarget): PsionicStagePlan {
  const stagingRelDir = path.posix.join("resources", "psionic", `${target.os}-${target.cpu}`)

  if (target.os === "darwin" && target.cpu === "arm64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "metal",
      binaryName: "psionic-transcribe-serve",
      binaryFormat: "macho-arm64",
      primaryKernel: "cohere-asr-kernels.metal",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/transcribe-build.sh",
      cudaTarget: null
    }
  }

  if (target.os === "win32" && target.cpu === "x64") {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-transcribe-serve.exe",
      binaryFormat: "pe-x64",
      primaryKernel: "cohere-asr-kernels-cuda.cu",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/transcribe-cuda-build.sh",
      cudaTarget: "windows"
    }
  }

  if (target.os === "linux" && (target.cpu === "x64" || target.cpu === "arm64")) {
    return {
      target,
      stagingRelDir,
      supported: true,
      backend: "cuda",
      binaryName: "psionic-transcribe-serve",
      binaryFormat: target.cpu === "arm64" ? "elf-arm64" : "elf-x64",
      primaryKernel: "cohere-asr-kernels-cuda.cu",
      fallbackKernel: null,
      buildScriptRelPath: "psionic/platform/transcribe-cuda-build.sh",
      cudaTarget: "linux"
    }
  }

  return {
    target,
    stagingRelDir,
    supported: false,
    backend: "none",
    binaryName: null,
    binaryFormat: null,
    primaryKernel: null,
    fallbackKernel: null,
    buildScriptRelPath: null,
    cudaTarget: null
  }
}

export function stageTranscribeMetalIfPresent(opts: {
  readonly sourceDir: string
  readonly stagingDir: string
  readonly target: DesktopTarget
  readonly hostPlatform: NodeJS.Platform
  readonly execFileSyncFn: typeof execFileSync
  readonly validateBinary: (binaryPath: string, expected: PsionicBinaryFormat) => void
  readonly validateKernel: (kernelPath: string) => void
  readonly stagedFiles: Array<string>
}): void {
  const transcribePlan = resolveTranscribeStagePlan(opts.target)
  if (
    !transcribePlan.supported ||
    !transcribePlan.binaryName ||
    !transcribePlan.binaryFormat ||
    !transcribePlan.primaryKernel
  ) {
    return
  }
  const srcTrBin = path.join(opts.sourceDir, transcribePlan.binaryName)
  const srcTrKernel = path.join(opts.sourceDir, transcribePlan.primaryKernel)
  if (!fs.existsSync(srcTrBin) || !fs.existsSync(srcTrKernel)) {
    return
  }
  const destTrBin = path.join(opts.stagingDir, transcribePlan.binaryName)
  const destTrKernel = path.join(opts.stagingDir, transcribePlan.primaryKernel)
  fs.copyFileSync(srcTrBin, destTrBin)
  fs.chmodSync(destTrBin, 0o755)
  opts.validateBinary(destTrBin, transcribePlan.binaryFormat)
  fs.copyFileSync(srcTrKernel, destTrKernel)
  opts.validateKernel(destTrKernel)
  opts.stagedFiles.push(transcribePlan.binaryName, transcribePlan.primaryKernel)
}

export function buildTranscribeIfPresent(opts: {
  readonly target: DesktopTarget
  readonly resolveScript: (
    scriptRelPath: string
  ) => { readonly scriptPath: string; readonly sourceRepoRoot: string } | null
  readonly workBuildDir: string
  readonly env: NodeJS.ProcessEnv
  readonly runExec: typeof execFileSync
}): void {
  const transcribePlan = resolveTranscribeStagePlan(opts.target)
  if (!transcribePlan.supported || !transcribePlan.buildScriptRelPath) return
  const resolved = opts.resolveScript(transcribePlan.buildScriptRelPath)
  if (!resolved) return
  opts.runExec("bash", [resolved.scriptPath, opts.workBuildDir], {
    cwd: resolved.sourceRepoRoot,
    env: opts.env,
    stdio: "inherit"
  })
}

export function stageTranscribeFallbackIfMissing(opts: {
  readonly target: DesktopTarget
  readonly stagingDir: string
  readonly hostPlatform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly runExec: typeof execFileSync
  readonly stagedFiles: Array<string>
  readonly resolveScript: (
    scriptRelPath: string
  ) => { readonly scriptPath: string; readonly sourceRepoRoot: string } | null
  readonly resolveToolchain: (
    sourceRepoRoot: string
  ) => { readonly coaxBin: string; readonly coaxLibDir: string } | null
  readonly validateBinary: (binaryPath: string, expected: PsionicBinaryFormat) => void
  readonly validateKernel: (kernelPath: string) => void
}): void {
  const trPlan = resolveTranscribeStagePlan(opts.target)
  if (
    !trPlan.supported ||
    !trPlan.binaryName ||
    !trPlan.binaryFormat ||
    !trPlan.primaryKernel ||
    !trPlan.buildScriptRelPath ||
    opts.stagedFiles.includes(trPlan.binaryName)
  ) {
    return
  }
  const resolved = opts.resolveScript(trPlan.buildScriptRelPath)
  if (!resolved) return
  const toolchain = opts.resolveToolchain(resolved.sourceRepoRoot)
  if (!toolchain) return
  const buildDir = path.join(resolved.sourceRepoRoot, "psionic", "build", `stage-${opts.target.target}`)
  fs.mkdirSync(buildDir, { recursive: true })
  opts.runExec("bash", [resolved.scriptPath, buildDir], {
    cwd: resolved.sourceRepoRoot,
    env: { ...opts.env, COAX: toolchain.coaxBin, COAX_LIB_DIR: toolchain.coaxLibDir },
    stdio: "inherit"
  })
  stageTranscribeMetalIfPresent({
    sourceDir: buildDir,
    stagingDir: opts.stagingDir,
    target: opts.target,
    hostPlatform: opts.hostPlatform,
    execFileSyncFn: opts.runExec,
    validateBinary: opts.validateBinary,
    validateKernel: opts.validateKernel,
    stagedFiles: opts.stagedFiles
  })
}
