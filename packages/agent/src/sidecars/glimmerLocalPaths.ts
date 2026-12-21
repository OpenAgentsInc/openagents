/**
 * Muse Glimmer 1.5 (`local/muse-glimmer-1.5`) local sidecar binary & checkpoint discovery
 * (`Q4_K` GGUF, `fractional_q4` `INT4 W4A8`, `NVFP4`, `DFlash-2 B=16`, and `PG15A` surgical LoRA).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { resolveBundledPsionicBinDirs, resolveExecutableInDirs } from "./binaryResolver.ts"

export interface MuseGlimmerInstalledPaths {
  readonly basePath: string | undefined
  readonly dflashDir: string | undefined
  readonly mmprojPath: string | undefined
  readonly loraPath: string | undefined
  readonly quantSuffix: string
}

export interface DiscoveredMuseGlimmerModel {
  readonly id: string
  readonly label: string
  readonly binaryPath: string
  readonly kernelsPath: string | undefined
  readonly modelPath: string
  readonly mtpPath: string | undefined
  readonly dflashDir?: string | undefined
  readonly mmprojPath: string | undefined
  readonly loraPath: string | undefined
  readonly loraInstalled: boolean
  readonly loraDownloadUrl?: string | undefined
  readonly loraSha256?: string | undefined
  readonly port: number
  readonly kind: "glimmer"
}

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function existingFile(candidate: string): string | undefined {
  try {
    const st = fs.statSync(candidate)
    return st.isFile() && st.size > 0 ? candidate : undefined
  } catch {
    return undefined
  }
}

function dirHasPartFiles(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((entry) => entry.endsWith(".part"))
  } catch {
    return false
  }
}

function resolveSafetensorsTrunkDir(dir: string, shardCount: number): string | undefined {
  if (dirHasPartFiles(dir)) return undefined
  if (
    !existingFile(path.join(dir, "model.safetensors.index.json")) &&
    !existingFile(path.join(dir, "model.safetensors"))
  ) {
    return undefined
  }
  if (!existingFile(path.join(dir, "tokenizer.json"))) return undefined
  for (let i = 1; i <= shardCount; i += 1) {
    const shardName = `model-${String(i).padStart(5, "0")}-of-${String(shardCount).padStart(5, "0")}.safetensors`
    if (!existingFile(path.join(dir, shardName))) return undefined
  }
  return dir
}

export function resolveMuseGlimmerInstalledPaths(modelsDir: string): MuseGlimmerInstalledPaths {
  const glimmerDir = path.join(modelsDir, "muse-glimmer-1.5")
  const glimmerInt4Dir = path.join(modelsDir, "muse-glimmer-1.5-int4")
  const glimmerNvfp4Dir = path.join(modelsDir, "muse-glimmer-1.5-nvfp4")

  const glimmerGgufReady =
    !dirHasPartFiles(glimmerDir) &&
    existingFile(path.join(glimmerDir, "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"))
  const glimmerInt4Ready = resolveSafetensorsTrunkDir(glimmerInt4Dir, 4)
  const glimmerNvfp4Ready = resolveSafetensorsTrunkDir(glimmerNvfp4Dir, 5)

  const basePath = glimmerGgufReady || glimmerInt4Ready || glimmerNvfp4Ready
  const activeRootDir =
    basePath === glimmerInt4Dir
      ? glimmerInt4Dir
      : basePath === glimmerNvfp4Dir
        ? glimmerNvfp4Dir
        : glimmerDir

  const dflashDir =
    basePath === glimmerInt4Dir
      ? existingFile(path.join(glimmerInt4Dir, "dflash2", "model.safetensors"))
        ? path.join(glimmerInt4Dir, "dflash2")
        : existingFile(path.join(modelsDir, "muse-glimmer-1.5-int4-assistant", "model.safetensors"))
          ? path.join(modelsDir, "muse-glimmer-1.5-int4-assistant")
          : undefined
      : basePath === glimmerNvfp4Dir
        ? existingFile(path.join(glimmerNvfp4Dir, "dflash2", "model.safetensors"))
          ? path.join(glimmerNvfp4Dir, "dflash2")
          : existingFile(
                path.join(modelsDir, "muse-glimmer-1.5-nvfp4-assistant", "model.safetensors")
              )
            ? path.join(modelsDir, "muse-glimmer-1.5-nvfp4-assistant")
            : undefined
        : existingFile(path.join(glimmerDir, "dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf"))

  const mmprojPath =
    existingFile(path.join(glimmerDir, "mmproj-Muse-Glimmer-1.5-INT4.gguf")) ??
    existingFile(path.join(glimmerDir, "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf"))
  const loraPath =
    existingFile(
      path.join(activeRootDir, "psionic-glimmer-1.5-surgical-lora", "adapter_model.safetensors")
    ) ??
    existingFile(
      path.join(glimmerDir, "psionic-glimmer-1.5-surgical-lora", "adapter_model.safetensors")
    ) ??
    existingFile(path.join(activeRootDir, "adapter_model.safetensors"))

  const quantSuffix =
    basePath === glimmerInt4Dir
      ? " · fractional_q4 W4A8"
      : basePath === glimmerNvfp4Dir
        ? " · NVFP4"
        : ""

  return {
    basePath,
    dflashDir,
    mmprojPath,
    loraPath,
    quantSuffix
  }
}

export function resolvePreferredGlimmerBinaryPath(opts: {
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly bundledBinDirs?: readonly string[] | undefined
  readonly platform?: NodeJS.Platform | undefined
}): string | null {
  const platform = opts.platform ?? process.platform
  const homeDir = opts.homeDir ?? os.homedir()
  const env = opts.env ?? process.env
  const explicit =
    env.OA_PSIONIC_GLIMMER_BIN?.trim() ||
    env.PSIONIC_GLIMMER_SERVE_BIN?.trim() ||
    env.PSIONIC_GLIMMER_BIN?.trim()
  if (explicit && isExecutableFile(explicit)) {
    return path.resolve(explicit)
  }
  const binName = platform === "win32" ? "psionic-glimmer-serve.exe" : "psionic-glimmer-serve"
  const bundledDirs = opts.bundledBinDirs ?? resolveBundledPsionicBinDirs({ env, platform })
  const bundledHit = resolveExecutableInDirs(binName, bundledDirs)
  const userHit = resolveExecutableInDirs(binName, [path.join(homeDir, ".openagents", "bin")])
  if (bundledHit && userHit) {
    try {
      const bMtime = fs.statSync(bundledHit).mtimeMs
      const uMtime = fs.statSync(userHit).mtimeMs
      return uMtime >= bMtime ? userHit : bundledHit
    } catch {
      return userHit
    }
  }
  return userHit ?? bundledHit
}

export function discoverInstalledMuseGlimmerModel(opts: {
  readonly homeDir: string
  readonly modelsDir: string
  readonly env: NodeJS.ProcessEnv
  readonly bundledBinDirs: readonly string[]
}): DiscoveredMuseGlimmerModel | undefined {
  const { homeDir, modelsDir, env, bundledBinDirs } = opts
  const {
    basePath: glimmerBase,
    dflashDir: glimmerDflash,
    mmprojPath: glimmerMmproj,
    loraPath: glimmerLora,
    quantSuffix
  } = resolveMuseGlimmerInstalledPaths(modelsDir)
  if (!glimmerBase) return undefined

  const glimmerBin = resolvePreferredGlimmerBinaryPath({
    homeDir,
    env,
    bundledBinDirs
  })
  if (!glimmerBin || !isExecutableFile(glimmerBin)) return undefined

  const explicitGlimmerKernels =
    env["OA_PSIONIC_GLIMMER_KERNELS"]?.trim() || env["GLIMMER_KERNELS_PATH"]?.trim()
  const kernelNames =
    process.platform === "darwin"
      ? ["glimmer-kernels.metal", "glimmer-kernels-cuda.ptxb", "glimmer-kernels-cuda.cu"]
      : ["glimmer-kernels-cuda.ptxb", "glimmer-kernels-cuda.cu", "glimmer-kernels.metal"]
  const psionicDir = env["PSIONIC_DIR"]?.trim()
  const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim()
  const slug = `${process.platform}-${process.arch}`
  const kernelDirs = [
    ...(psionicDir
      ? [
          psionicDir,
          path.join(psionicDir, slug),
          path.join(psionicDir, "psionic", "build"),
          path.join(psionicDir, "psionic", "build", `stage-${slug}`),
          path.join(psionicDir, "build")
        ]
      : []),
    ...(prebuiltDir ? [prebuiltDir, path.join(prebuiltDir, slug)] : []),
    path.dirname(glimmerBin),
    ...bundledBinDirs,
    path.join(homeDir, ".openagents", "bin")
  ]
  let glimmerKernels: string | undefined = explicitGlimmerKernels
    ? existingFile(explicitGlimmerKernels)
    : undefined
  if (!glimmerKernels) {
    for (const kn of kernelNames) {
      for (const kd of kernelDirs) {
        const hit = existingFile(path.join(kd, kn))
        if (hit) {
          glimmerKernels = hit
          break
        }
      }
      if (glimmerKernels) break
    }
  }

  const glimmerBackend =
    process.platform === "linux"
      ? "Local CUDA"
      : process.platform === "win32"
        ? "Local GPU"
        : "Local Metal"
  const pg15aSuffix = glimmerLora ? " + PG15A" : ""

  return {
    id: "local/muse-glimmer-1.5",
    label: glimmerDflash
      ? `Muse Glimmer 1.5 — 30B${pg15aSuffix} + DFlash2 (${glimmerBackend}${quantSuffix})`
      : `Muse Glimmer 1.5 — 30B${pg15aSuffix} (${glimmerBackend}${quantSuffix})`,
    binaryPath: glimmerBin,
    kernelsPath: glimmerKernels,
    modelPath: glimmerBase,
    mtpPath: undefined,
    dflashDir: glimmerDflash,
    mmprojPath: glimmerMmproj,
    loraPath: glimmerLora,
    loraInstalled: Boolean(glimmerLora),
    port: 8096,
    kind: "glimmer"
  }
}
