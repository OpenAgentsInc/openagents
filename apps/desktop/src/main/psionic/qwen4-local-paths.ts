// Firm reason: 6 (Electron desktop main-process Psionic Qwen4-35B-A3B binary/checkpoint/companion path resolver #14337)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Option } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { loadQwen4LocalEnvConfig } from "../desktopEnvConfig.ts"
import {
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_MODEL_CATALOG,
  QWEN4_MODEL_DIR_NAME,
  getVariantById,
  type PsionicModelVariant
} from "./catalog.ts"
import type { PsionicBackend } from "./hardware.ts"

export interface Qwen4LocalResolvedPaths {
  readonly supported: boolean
  readonly backend: PsionicBackend
  readonly binaryPath: string | null
  readonly kernelsPath: string | null
  readonly modelDir: string | null
  readonly modelPath: string | null
  readonly variantId: string | null
  readonly installed: boolean
  readonly mtpPresent: boolean
  readonly mtpPath: string | null
  readonly mmprojPresent: boolean
  readonly mmprojPath: string | null
  readonly prefixCacheDir: string | null
}

export interface Qwen4LocalPathOptions {
  readonly resourcesPath?: string | undefined
  readonly isPackaged?: boolean | undefined
  readonly repoRoot?: string | null | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly preferredVariantId?: string | null | undefined
  /** Allows `/Users/christopherdavid/work/psionic/psionic/build` fallback in unpackaged dev runs (default `true` unless `repoRoot === null`). */
  readonly allowDevWorktreeFallback?: boolean | undefined
}

export const DEFAULT_QWEN4_LOCAL_PORT = 8093
export const DEV_PSIONIC_WORKTREE_ROOT = "/Users/christopherdavid/work/psionic"

export function resolveQwen4PrefixCacheDir(
  homeDir: string = os.homedir(),
  env?: NodeJS.ProcessEnv
): string {
  const explicit = Option.getOrUndefined(loadQwen4LocalEnvConfig(env).prefixCacheDir)
  if (explicit) {
    return explicit
  }
  return path.join(homeDir, ".openagents", "cache", "psionic")
}

export function formatQwen4PickerDisplayName(_input: {
  readonly installed: boolean
  readonly quantization?: string | null | undefined
  readonly mtpActive?: boolean | undefined
  readonly visionReady?: boolean | undefined
}): string {
  return "Qwen4 35B-A3B"
}

export function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

function resolveTargetBackendAndFiles(
  platform: NodeJS.Platform,
  arch: string
): {
  readonly supported: boolean
  readonly backend: PsionicBackend
  readonly binaryName: string | null
  readonly kernelFiles: readonly string[]
} {
  if (platform === "darwin" && arch === "arm64") {
    return {
      supported: true,
      backend: "metal",
      binaryName: "psionic-qwen4-serve",
      kernelFiles: ["qwen4-kernels.metal"]
    }
  }
  if (platform === "win32" && arch === "x64") {
    return {
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve.exe",
      kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"]
    }
  }
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
    return {
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve",
      kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"]
    }
  }
  return { supported: false, backend: "none", binaryName: null, kernelFiles: [] }
}

function defaultIsPackaged(): boolean {
  const proc = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string }
  return (
    typeof proc.resourcesPath === "string" &&
    proc.resourcesPath.length > 0 &&
    proc.defaultApp !== true
  )
}

function checkVariantFilesPresent(modelDir: string, variant: PsionicModelVariant): string | null {
  if (variant.shards && variant.shards.length > 0) {
    for (const shard of variant.shards) {
      if (!isNonEmptyFile(path.join(modelDir, shard.fileName))) return null
    }
    return path.join(modelDir, variant.shards[0]!.fileName)
  }
  const primary = path.join(modelDir, variant.fileName)
  return isNonEmptyFile(primary) ? primary : null
}

function checkSplitShardsComplete(modelDir: string, firstShardName: string): boolean {
  const match = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(firstShardName)
  if (!match) return true
  const prefix = match[1]!
  const totalCount = Number.parseInt(match[2]!, 10)
  if (!Number.isInteger(totalCount) || totalCount < 1 || totalCount > 128) return false
  for (let idx = 1; idx <= totalCount; idx += 1) {
    if (
      !isNonEmptyFile(
        path.join(modelDir, `${prefix}-${String(idx).padStart(5, "0")}-of-${match[2]!}.gguf`)
      )
    ) {
      return false
    }
  }
  return true
}

export function resolveQwen4LocalPaths(opts: Qwen4LocalPathOptions = {}): Qwen4LocalResolvedPaths {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const envCfg = loadQwen4LocalEnvConfig(opts.env)
  const homeDir = opts.homeDir ?? os.homedir()
  const isPackaged = opts.isPackaged ?? defaultIsPackaged()

  const targetInfo = resolveTargetBackendAndFiles(platform, arch)
  if (!targetInfo.supported || !targetInfo.binaryName) {
    return {
      supported: false,
      backend: "none",
      binaryPath: null,
      kernelsPath: null,
      modelDir: null,
      modelPath: null,
      variantId: null,
      installed: false,
      mtpPresent: false,
      mtpPath: null,
      mmprojPresent: false,
      mmprojPath: null,
      prefixCacheDir: null
    }
  }

  const targetSlug = `${platform}-${arch}`
  const binaryCandidates: string[] = []
  const envBin = Option.getOrUndefined(envCfg.bin)
  if (envBin) binaryCandidates.push(envBin)
  if (opts.resourcesPath) {
    binaryCandidates.push(
      path.join(opts.resourcesPath, "psionic", targetSlug, targetInfo.binaryName),
      path.join(opts.resourcesPath, "psionic", targetInfo.binaryName),
      path.join(opts.resourcesPath, targetInfo.binaryName)
    )
  }
  binaryCandidates.push(path.join(homeDir, ".openagents", "bin", targetInfo.binaryName))

  const allowDevFallback =
    !isPackaged && (opts.allowDevWorktreeFallback ?? opts.repoRoot !== null)
  if (!isPackaged) {
    if (opts.repoRoot) {
      binaryCandidates.push(
        path.join(
          opts.repoRoot,
          "apps",
          "desktop",
          "resources",
          "psionic",
          targetSlug,
          targetInfo.binaryName
        ),
        path.join(opts.repoRoot, "psionic", "build", targetInfo.binaryName),
        path.join(opts.repoRoot, "psionic", "build", `stage-${targetSlug}`, targetInfo.binaryName),
        path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", targetInfo.binaryName),
        path.join(
          opts.repoRoot,
          "vendor",
          "psionic",
          "psionic",
          "build",
          `stage-${targetSlug}`,
          targetInfo.binaryName
        ),
        path.resolve(opts.repoRoot, "..", "psionic", "psionic", "build", targetInfo.binaryName)
      )
    }
    if (allowDevFallback) {
      binaryCandidates.push(
        path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "build", targetInfo.binaryName)
      )
    }
  }

  let binaryPath: string | null = null
  for (const candidate of binaryCandidates) {
    if (isNonEmptyFile(candidate)) {
      binaryPath = candidate
      break
    }
  }

  const kernelCandidates: string[] = []
  const envKernels = Option.getOrUndefined(envCfg.kernels)
  if (envKernels) {
    kernelCandidates.push(envKernels)
  }
  for (const kernelFile of targetInfo.kernelFiles) {
    if (binaryPath) {
      const binDir = path.dirname(binaryPath)
      kernelCandidates.push(path.join(binDir, kernelFile))
      if (targetInfo.backend === "metal") {
        kernelCandidates.push(path.resolve(binDir, "..", "metal", kernelFile))
      } else if (targetInfo.backend === "cuda") {
        kernelCandidates.push(path.resolve(binDir, "..", "cuda", kernelFile))
      }
    }
    if (opts.resourcesPath) {
      kernelCandidates.push(path.join(opts.resourcesPath, "psionic", targetSlug, kernelFile))
      kernelCandidates.push(path.join(opts.resourcesPath, "psionic", kernelFile))
      kernelCandidates.push(path.join(opts.resourcesPath, kernelFile))
    }
    kernelCandidates.push(path.join(homeDir, ".openagents", "bin", kernelFile))
    if (!isPackaged) {
      if (opts.repoRoot) {
        kernelCandidates.push(
          path.join(
            opts.repoRoot,
            "apps",
            "desktop",
            "resources",
            "psionic",
            targetSlug,
            kernelFile
          )
        )
        kernelCandidates.push(path.join(opts.repoRoot, "psionic", "build", kernelFile))
        if (targetInfo.backend === "metal") {
          kernelCandidates.push(path.join(opts.repoRoot, "psionic", "metal", kernelFile))
          kernelCandidates.push(
            path.join(opts.repoRoot, "vendor", "psionic", "psionic", "metal", kernelFile)
          )
        } else if (targetInfo.backend === "cuda") {
          kernelCandidates.push(path.join(opts.repoRoot, "psionic", "cuda", kernelFile))
          kernelCandidates.push(
            path.join(opts.repoRoot, "vendor", "psionic", "psionic", "cuda", kernelFile)
          )
        }
        kernelCandidates.push(
          path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", kernelFile)
        )
      }
      if (allowDevFallback) {
        kernelCandidates.push(
          path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "build", kernelFile)
        )
        if (targetInfo.backend === "metal") {
          kernelCandidates.push(
            path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "metal", kernelFile)
          )
        } else if (targetInfo.backend === "cuda") {
          kernelCandidates.push(
            path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "cuda", kernelFile)
          )
        }
      }
    }
  }

  let kernelsPath: string | null = null
  for (const candidate of kernelCandidates) {
    if (isNonEmptyFile(candidate)) {
      kernelsPath = candidate
      break
    }
  }

  const explicitModelPath = Option.getOrElse(envCfg.modelPath, () => "")
  const explicitModelDir = Option.getOrElse(envCfg.modelDir, () => "")
  const defaultModelDir = path.join(homeDir, ".openagents", "models", QWEN4_MODEL_DIR_NAME)

  let modelDir: string | null = explicitModelDir || defaultModelDir
  let modelPath: string | null = null
  let variantId: string | null = null
  let cachedModelDirEntries: ReadonlyArray<string> | null = null
  const listModelDirSorted = (dir: string): ReadonlyArray<string> => {
    if (cachedModelDirEntries !== null) return cachedModelDirEntries
    try {
      cachedModelDirEntries = fs.readdirSync(dir).sort()
    } catch (err) {
      recordNonFatalError("qwen4-local", err, "readdir-model-dir")
      cachedModelDirEntries = []
    }
    return cachedModelDirEntries
  }

  if (explicitModelPath && isNonEmptyFile(explicitModelPath)) {
    modelPath = explicitModelPath
    if (!explicitModelDir) {
      modelDir = path.dirname(explicitModelPath)
    }
    const base = path.basename(explicitModelPath)
    const matching = QWEN4_MODEL_CATALOG.find((v) => v.fileName === base)
    variantId = matching?.id ?? null
  } else if (modelDir) {
    const preferred = opts.preferredVariantId
      ? getVariantById(opts.preferredVariantId, QWEN4_MODEL_CATALOG)
      : undefined
    if (preferred) {
      const found = checkVariantFilesPresent(modelDir, preferred)
      if (found) {
        modelPath = found
        variantId = preferred.id
      }
    }

    if (!modelPath) {
      const orderedCatalog = [
        QWEN4_35B_A3B_Q4KM,
        QWEN4_35B_A3B_Q8_0,
        QWEN4_35B_A3B_IQ2XS,
        QWEN4_35B_A3B_CUSTOM
      ]
      for (const candidate of orderedCatalog) {
        const found = checkVariantFilesPresent(modelDir, candidate)
        if (found) {
          modelPath = found
          variantId = candidate.id
          break
        }
      }
    }

    if (!modelPath) {
      for (const entry of listModelDirSorted(modelDir)) {
        if (!entry.toLowerCase().endsWith(".gguf")) continue
        if (/^(mtp|mmproj)-/i.test(entry)) continue
        const shardMatch = /-(\d{5})-of-\d{5}\.gguf$/i.exec(entry)
        if (shardMatch && shardMatch[1] !== "00001") continue
        const full = path.join(modelDir, entry)
        if (!isNonEmptyFile(full)) continue
        if (shardMatch && !checkSplitShardsComplete(modelDir, entry)) continue
        modelPath = full
        break
      }
    }
  }

  let mtpPath: string | null = null
  let mmprojPath: string | null = null

  const explicitMtp = Option.getOrElse(envCfg.mtpPath, () => "")
  if (explicitMtp && isNonEmptyFile(explicitMtp)) {
    mtpPath = explicitMtp
  }
  const explicitMmproj = Option.getOrElse(envCfg.mmprojPath, () => "")
  if (explicitMmproj && isNonEmptyFile(explicitMmproj)) {
    mmprojPath = explicitMmproj
  }

  if (modelDir) {
    if (!mtpPath) {
      const preferredMtps = [
        path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"),
        path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf")
      ]
      const foundMtp = preferredMtps.find((p) => isNonEmptyFile(p))
      if (foundMtp) {
        mtpPath = foundMtp
      } else {
        const match = listModelDirSorted(modelDir).find(
          (f) => /^mtp-qwen4-35b-a3b-.*\.gguf$/i.test(f) && isNonEmptyFile(path.join(modelDir, f))
        )
        if (match) {
          mtpPath = path.join(modelDir, match)
        }
      }
    }

    if (!mmprojPath) {
      const preferredMmprojs = [
        path.join(modelDir, "mmproj-Qwen4-35B-A3B-Q8_0.gguf"),
        path.join(modelDir, "mmproj-Qwen4-35B-A3B-BF16.gguf")
      ]
      const foundMmproj = preferredMmprojs.find((p) => isNonEmptyFile(p))
      if (foundMmproj) {
        mmprojPath = foundMmproj
      } else {
        const match = listModelDirSorted(modelDir).find(
          (f) =>
            /^mmproj-qwen4-35b-a3b-.*\.gguf$/i.test(f) && isNonEmptyFile(path.join(modelDir, f))
        )
        if (match) {
          mmprojPath = path.join(modelDir, match)
        }
      }
    }
  }

  return {
    supported: true,
    backend: targetInfo.backend,
    binaryPath,
    kernelsPath,
    modelDir,
    modelPath,
    variantId,
    installed: Boolean(binaryPath && kernelsPath && modelPath),
    mtpPresent: mtpPath !== null,
    mtpPath,
    mmprojPresent: mmprojPath !== null,
    mmprojPath,
    prefixCacheDir: resolveQwen4PrefixCacheDir(homeDir, opts.env)
  }
}
