/**
 * Muse Glimmer 1.5 (`local/muse-glimmer-1.5`) local model artifact discovery helper
 * extracted from `localPsionic.ts` to keep `localPsionic.ts` within its `TC-01` line budget.
 */
import fs from "node:fs"
import path from "node:path"

export interface MuseGlimmerInstalledPaths {
  readonly basePath: string | undefined
  readonly dflashDir: string | undefined
  readonly mmprojPath: string | undefined
  readonly loraPath: string | undefined
  readonly quantSuffix: string
}

function existingFile(candidate: string): string | undefined {
  try {
    return fs.statSync(candidate).isFile() ? candidate : undefined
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

  const mmprojPath = existingFile(path.join(glimmerDir, "mmproj-Muse-Glimmer-1.5-30B-INT4.gguf"))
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
