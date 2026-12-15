/**
 * Shared cross-platform Psionic Qwen4/PQ4A binary, kernel, multi-shard GGUF,
 * companion (MTP, MMPROJ, DFlash2), and surgical LoRA path resolver.
 *
 * Used by both OpenAgents Desktop and Psionic Code (`apps/psionic-code`) so both
 * apps resolve identical binaries (bundled npm optionalDependencies, Electron
 * resources, `~/.openagents/bin`, or dev builds) and identical weights under
 * `~/.openagents/models/qwen4-35b-a3b/`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_MODEL_CATALOG,
  QWEN4_MODEL_DIR_NAME,
  getVariantById,
  type PsionicModelVariant,
} from "./catalog.ts";
import type { PsionicBackend } from "./hardware.ts";

export interface SharedQwen4ResolvedPaths {
  readonly supported: boolean;
  readonly backend: PsionicBackend;
  readonly binaryPath: string | null;
  readonly kernelsPath: string | null;
  readonly modelDir: string | null;
  readonly modelPath: string | null;
  readonly variantId: string | null;
  readonly installed: boolean;
  readonly mtpPresent: boolean;
  readonly mtpPath: string | null;
  readonly mmprojPresent: boolean;
  readonly mmprojPath: string | null;
  readonly dflashPresent: boolean;
  readonly dflashDir: string | null;
  readonly pq4aLoraPresent: boolean;
  readonly pq4aLoraPath: string | null;
  readonly prefixCacheDir: string | null;
}

export interface SharedQwen4PathOptions {
  readonly bundledBinDirs?: readonly string[] | undefined;
  readonly resourcesPath?: string | undefined;
  readonly isPackaged?: boolean | undefined;
  readonly repoRoot?: string | null | undefined;
  readonly homeDir?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly preferredVariantId?: string | null | undefined;
}

export const SHARED_QWEN4_DEFAULT_PORT = 8093;

function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

export function resolveQwen4TargetFiles(
  platform: NodeJS.Platform,
  arch: string,
): {
  readonly supported: boolean;
  readonly backend: PsionicBackend;
  readonly binaryName: string | null;
  readonly kernelFiles: readonly string[];
} {
  if (platform === "darwin" && arch === "arm64") {
    return {
      supported: true,
      backend: "metal",
      binaryName: "psionic-qwen4-serve",
      kernelFiles: ["qwen4-kernels.metal"],
    };
  }
  if (platform === "win32" && arch === "x64") {
    return {
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve.exe",
      kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"],
    };
  }
  if (platform === "linux" && (arch === "x64" || arch === "arm64")) {
    return {
      supported: true,
      backend: "cuda",
      binaryName: "psionic-qwen4-serve",
      kernelFiles: ["qwen4-kernels-cuda.ptxb", "qwen4-kernels-cuda.cu"],
    };
  }
  return { supported: false, backend: "none", binaryName: null, kernelFiles: [] };
}

function checkVariantFilesPresent(
  modelDir: string,
  variant: PsionicModelVariant,
): string | null {
  if (variant.shards && variant.shards.length > 0) {
    for (const shard of variant.shards) {
      if (!isNonEmptyFile(path.join(modelDir, shard.fileName))) return null;
    }
    return path.join(modelDir, variant.shards[0]!.fileName);
  }
  const primary = path.join(modelDir, variant.fileName);
  return isNonEmptyFile(primary) ? primary : null;
}

export function checkSplitGgufShardsComplete(
  modelDir: string,
  firstShardName: string,
): boolean {
  const match = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(firstShardName);
  if (!match) return true;
  const prefix = match[1]!;
  const totalCount = Number.parseInt(match[2]!, 10);
  if (!Number.isInteger(totalCount) || totalCount < 1 || totalCount > 128) return false;
  for (let idx = 1; idx <= totalCount; idx += 1) {
    const expected = `${prefix}-${String(idx).padStart(5, "0")}-of-${match[2]!}.gguf`;
    if (!isNonEmptyFile(path.join(modelDir, expected))) {
      return false;
    }
  }
  return true;
}

function readSortedDir(dir: string): readonly string[] {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

export function resolveSharedQwen4Paths(
  opts: SharedQwen4PathOptions = {},
): SharedQwen4ResolvedPaths {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const isPackaged = opts.isPackaged ?? false;
  const targetInfo = resolveQwen4TargetFiles(platform, arch);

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
      dflashPresent: false,
      dflashDir: null,
      pq4aLoraPresent: false,
      pq4aLoraPath: null,
      prefixCacheDir: null,
    };
  }

  const targetSlug = `${platform}-${arch}`;
  const binaryCandidates: string[] = [];
  const envBin = env["OA_PSIONIC_QWEN4_BIN"]?.trim() || env["QWEN4_SERVE_BIN"]?.trim();
  if (envBin) binaryCandidates.push(envBin);

  for (const dir of opts.bundledBinDirs ?? []) {
    if (dir) {
      binaryCandidates.push(
        path.join(dir, targetInfo.binaryName),
        path.join(dir, targetSlug, targetInfo.binaryName),
      );
    }
  }
  if (opts.resourcesPath) {
    binaryCandidates.push(
      path.join(opts.resourcesPath, "psionic", targetSlug, targetInfo.binaryName),
      path.join(opts.resourcesPath, "psionic", targetInfo.binaryName),
      path.join(opts.resourcesPath, targetInfo.binaryName),
    );
  }
  binaryCandidates.push(path.join(homeDir, ".openagents", "bin", targetInfo.binaryName));

  if (!isPackaged && opts.repoRoot) {
    binaryCandidates.push(
      path.join(opts.repoRoot, "apps", "desktop", "resources", "psionic", targetSlug, targetInfo.binaryName),
      path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", targetInfo.binaryName),
      path.join(opts.repoRoot, "vendor", "psionic", "psionic", "build", `stage-${targetSlug}`, targetInfo.binaryName),
    );
  }

  let binaryPath: string | null = null;
  for (const candidate of binaryCandidates) {
    if (isNonEmptyFile(candidate)) {
      binaryPath = candidate;
      break;
    }
  }

  const kernelCandidates: string[] = [];
  const envKernels = env["OA_PSIONIC_QWEN4_KERNELS"]?.trim() || env["QWEN4_KERNELS_PATH"]?.trim();
  if (envKernels) kernelCandidates.push(envKernels);

  for (const kernelFile of targetInfo.kernelFiles) {
    if (binaryPath) {
      const binDir = path.dirname(binaryPath);
      kernelCandidates.push(path.join(binDir, kernelFile));
      if (targetInfo.backend === "metal") {
        kernelCandidates.push(path.resolve(binDir, "..", "metal", kernelFile));
      } else if (targetInfo.backend === "cuda") {
        kernelCandidates.push(path.resolve(binDir, "..", "cuda", kernelFile));
      }
    }
    for (const dir of opts.bundledBinDirs ?? []) {
      if (dir) {
        kernelCandidates.push(
          path.join(dir, kernelFile),
          path.join(dir, targetSlug, kernelFile),
        );
      }
    }
    if (opts.resourcesPath) {
      kernelCandidates.push(
        path.join(opts.resourcesPath, "psionic", targetSlug, kernelFile),
        path.join(opts.resourcesPath, "psionic", kernelFile),
        path.join(opts.resourcesPath, kernelFile),
      );
    }
    kernelCandidates.push(path.join(homeDir, ".openagents", "bin", kernelFile));
  }

  let kernelsPath: string | null = null;
  for (const candidate of kernelCandidates) {
    if (isNonEmptyFile(candidate)) {
      kernelsPath = candidate;
      break;
    }
  }

  const explicitModelPath = env["OA_PSIONIC_QWEN4_MODEL"]?.trim() || env["QWEN4_MODEL_PATH"]?.trim() || "";
  const explicitModelDir = env["OA_PSIONIC_QWEN4_MODEL_DIR"]?.trim() || "";
  const modelDir = explicitModelDir || path.join(homeDir, ".openagents", "models", QWEN4_MODEL_DIR_NAME);

  let modelPath: string | null = null;
  let variantId: string | null = null;

  if (explicitModelPath && isNonEmptyFile(explicitModelPath)) {
    modelPath = explicitModelPath;
    const base = path.basename(explicitModelPath);
    variantId = QWEN4_MODEL_CATALOG.find((v) => v.fileName === base)?.id ?? null;
  } else {
    const preferred = opts.preferredVariantId
      ? getVariantById(opts.preferredVariantId, QWEN4_MODEL_CATALOG)
      : undefined;
    if (preferred) {
      const found = checkVariantFilesPresent(modelDir, preferred);
      if (found) {
        modelPath = found;
        variantId = preferred.id;
      }
    }
    if (!modelPath) {
      for (const candidate of [
        QWEN4_35B_A3B_Q4KM,
        QWEN4_35B_A3B_Q8_0,
        QWEN4_35B_A3B_IQ2XS,
        QWEN4_35B_A3B_CUSTOM,
      ]) {
        const found = checkVariantFilesPresent(modelDir, candidate);
        if (found) {
          modelPath = found;
          variantId = candidate.id;
          break;
        }
      }
    }
    if (!modelPath) {
      for (const entry of readSortedDir(modelDir)) {
        if (!entry.toLowerCase().endsWith(".gguf")) continue;
        if (/^(mtp|mmproj)-/i.test(entry)) continue;
        const shardMatch = /-(\d{5})-of-\d{5}\.gguf$/i.exec(entry);
        if (shardMatch && shardMatch[1] !== "00001") continue;
        const full = path.join(modelDir, entry);
        if (!isNonEmptyFile(full)) continue;
        if (shardMatch && !checkSplitGgufShardsComplete(modelDir, entry)) continue;
        modelPath = full;
        break;
      }
    }
  }

  const dirEntries = readSortedDir(modelDir);

  let mtpPath: string | null = null;
  for (const candidate of [
    path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_0.gguf"),
    path.join(modelDir, "mtp-Qwen4-35B-A3B-Q4_K_M.gguf"),
  ]) {
    if (isNonEmptyFile(candidate)) {
      mtpPath = candidate;
      break;
    }
  }
  if (!mtpPath) {
    const matched = dirEntries.find(
      (f) => /^mtp-qwen4-35b-a3b-.*\.gguf$/i.test(f) && isNonEmptyFile(path.join(modelDir, f)),
    );
    if (matched) mtpPath = path.join(modelDir, matched);
  }

  let mmprojPath: string | null = null;
  for (const candidate of [
    path.join(modelDir, "mmproj-Qwen4-35B-A3B-Q8_0.gguf"),
    path.join(modelDir, "mmproj-Qwen4-35B-A3B-BF16.gguf"),
  ]) {
    if (isNonEmptyFile(candidate)) {
      mmprojPath = candidate;
      break;
    }
  }
  if (!mmprojPath) {
    const matched = dirEntries.find(
      (f) => /^mmproj-qwen4-35b-a3b-.*\.gguf$/i.test(f) && isNonEmptyFile(path.join(modelDir, f)),
    );
    if (matched) mmprojPath = path.join(modelDir, matched);
  }

  const dflashCandidate = path.join(modelDir, "dflash2");
  const dflashDir = isNonEmptyFile(path.join(dflashCandidate, "model.safetensors"))
    ? dflashCandidate
    : null;

  const pq4aLoraCandidate = path.join(
    modelDir,
    "psionic-surgical-lora",
    "adapter_model.safetensors",
  );
  const pq4aLoraPresent = isNonEmptyFile(pq4aLoraCandidate);

  const prefixCacheDir =
    env["QWEN4_PREFIX_CACHE_DIR"]?.trim() ||
    path.join(homeDir, ".openagents", "cache", "psionic");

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
    dflashPresent: dflashDir !== null,
    dflashDir,
    pq4aLoraPresent,
    pq4aLoraPath: pq4aLoraCandidate,
    prefixCacheDir,
  };
}
