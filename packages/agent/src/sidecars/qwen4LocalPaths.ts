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
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs,
} from "./binaryResolver.ts";
import {
  QWEN4_35B_A3B_CUSTOM,
  QWEN4_35B_A3B_IQ2XS,
  QWEN4_35B_A3B_Q4KM,
  QWEN4_35B_A3B_Q8_0,
  QWEN4_DFLASH2_COMPANION,
  QWEN4_DFLASH2_CONFIG_COMPANION,
  QWEN4_MODEL_CATALOG,
  QWEN4_MODEL_DIR_NAME,
  QWEN4_PQ4A_OCTASOUP_V46_LORA_REL_PATH,
  QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH,
  QWEN4_PQ4A_ULTRA_V69_LORA_REL_PATH,
  QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH,
  QWEN4_PQ4A_SOUP_V40_V41_LORA_REL_PATH,
  QWEN4_PQ4A_TRISOUP_V42_LORA_REL_PATH,
  QWEN4_PQ4A_V37_LORA_REL_PATH,
  QWEN4_PQ4A_V41_LORA_REL_PATH,
  QWEN4_PQ4A_V45_QUADSOUP_LORA_REL_PATH,
  QWEN4_RADIXARK_BASE_DFLASH2_BYTES,
  getVariantById,
  type PsionicModelVariant,
  type Q4c1WorkspaceProfile,
} from "./catalog.ts";
import type { PsionicBackend } from "./hardware.ts";
import { PsionicModelStore, type PsionicDownloadProgress } from "./store.ts";
import { resolveSwarmBinaryPath } from "./swarmSeedManager.ts";

export interface InstalledQ4c1CartridgeOnDisk {
  readonly cartridgeId: string;
  readonly profile: Q4c1WorkspaceProfile;
  readonly cartridgeDir: string;
  readonly manifestPath: string;
  readonly shardPath: string;
  readonly sumsPath: string;
  readonly shardBytes: number;
  readonly padRatio: number;
  readonly hasSharedDownDelta: boolean;
}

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
  readonly dflashLegacyBase: boolean;
  readonly pq4aLoraPresent: boolean;
  readonly pq4aLoraPath: string | null;
  readonly prefixCacheDir: string | null;
  readonly cartridgesDir?: string | null;
  readonly installedCartridges?: readonly InstalledQ4c1CartridgeOnDisk[];
  readonly preferredCartridgePath?: string | null;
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
      dflashLegacyBase: false,
      pq4aLoraPresent: false,
      pq4aLoraPath: null,
      prefixCacheDir: null,
      cartridgesDir: null,
      installedCartridges: [],
      preferredCartridgePath: null,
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

  const psionicDir = env["PSIONIC_DIR"]?.trim();
  const prebuiltDir = env["OA_PSIONIC_PREBUILT_DIR"]?.trim();
  for (const kernelFile of targetInfo.kernelFiles) {
    if (psionicDir) {
      kernelCandidates.push(
        path.join(psionicDir, kernelFile),
        path.join(psionicDir, targetSlug, kernelFile),
        path.join(psionicDir, "psionic", "build", kernelFile),
        path.join(psionicDir, "psionic", "build", `stage-${targetSlug}`, kernelFile),
        path.join(psionicDir, "build", kernelFile),
      );
    }
    if (prebuiltDir) {
      kernelCandidates.push(
        path.join(prebuiltDir, kernelFile),
        path.join(prebuiltDir, targetSlug, kernelFile),
      );
    }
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
  const dflashWeightsCandidate = path.join(dflashCandidate, QWEN4_DFLASH2_COMPANION.fileName);
  let dflashDir: string | null = null;
  let dflashLegacyBase = false;
  try {
    const dfStat = fs.statSync(dflashWeightsCandidate);
    if (dfStat.isFile() && dfStat.size > 0) {
      dflashDir = dflashCandidate;
      dflashLegacyBase = dfStat.size === QWEN4_RADIXARK_BASE_DFLASH2_BYTES;
    }
  } catch {
    dflashDir = null;
  }

  const explicitLoraEnv = env["OA_PSIONIC_QWEN4_LORA"]?.trim() || "";
  const v72OrthA070Candidate = path.join(modelDir, QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH);
  const ultraV69Candidate = path.join(modelDir, QWEN4_PQ4A_ULTRA_V69_LORA_REL_PATH);
  const octasoupV46Candidate = path.join(modelDir, QWEN4_PQ4A_OCTASOUP_V46_LORA_REL_PATH);
  const v45QuadsoupCandidate = path.join(modelDir, QWEN4_PQ4A_V45_QUADSOUP_LORA_REL_PATH);
  const pentasoupV44Candidate = path.join(modelDir, QWEN4_PQ4A_PENTASOUP_V44_LORA_REL_PATH);
  const trisoupV42Candidate = path.join(modelDir, QWEN4_PQ4A_TRISOUP_V42_LORA_REL_PATH);
  const soupLoraCandidate = path.join(modelDir, QWEN4_PQ4A_SOUP_V40_V41_LORA_REL_PATH);
  const v37LoraCandidate = path.join(modelDir, QWEN4_PQ4A_V37_LORA_REL_PATH);
  const v41LoraCandidate = path.join(modelDir, QWEN4_PQ4A_V41_LORA_REL_PATH);
  const v35LoraCandidate = path.join(
    modelDir,
    "psionic-surgical-lora",
    "adapter_model.safetensors",
  );
  const pq4aLoraCandidate =
    explicitLoraEnv && isNonEmptyFile(explicitLoraEnv)
      ? explicitLoraEnv
      : isNonEmptyFile(v72OrthA070Candidate)
        ? v72OrthA070Candidate
        : isNonEmptyFile(ultraV69Candidate)
          ? ultraV69Candidate
        : isNonEmptyFile(octasoupV46Candidate)
          ? octasoupV46Candidate
        : isNonEmptyFile(v45QuadsoupCandidate)
          ? v45QuadsoupCandidate
          : isNonEmptyFile(pentasoupV44Candidate)
            ? pentasoupV44Candidate
            : isNonEmptyFile(trisoupV42Candidate)
              ? trisoupV42Candidate
              : isNonEmptyFile(soupLoraCandidate)
                ? soupLoraCandidate
                : isNonEmptyFile(v37LoraCandidate)
                  ? v37LoraCandidate
                  : isNonEmptyFile(v41LoraCandidate)
                    ? v41LoraCandidate
                    : v35LoraCandidate;
  const pq4aLoraPresent = isNonEmptyFile(pq4aLoraCandidate);

  const prefixCacheDir =
    env["QWEN4_PREFIX_CACHE_DIR"]?.trim() ||
    path.join(homeDir, ".openagents", "cache", "psionic");

  const cartridgesDir =
    env["OA_PSIONIC_QWEN4_CARTRIDGE_DIR"]?.trim() || path.join(modelDir, "cartridges");
  const installedCartridges = discoverInstalledQ4c1Cartridges(cartridgesDir);
  const explicitCartridge = env["OA_PSIONIC_QWEN4_CARTRIDGE"]?.trim() || "";
  const preferredCartridgePath =
    explicitCartridge && fs.existsSync(explicitCartridge)
      ? explicitCartridge
      : installedCartridges[0]?.cartridgeDir ?? null;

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
    dflashLegacyBase,
    pq4aLoraPresent,
    pq4aLoraPath: pq4aLoraCandidate,
    prefixCacheDir,
    cartridgesDir,
    installedCartridges,
    preferredCartridgePath,
  };
}

function normalizeManifestWorkspaceProfile(rawId: string, rawProfile: string): Q4c1WorkspaceProfile {
  const combined = `${rawId} ${rawProfile}`.toLowerCase();
  if (combined.includes("rust") || combined.includes("cargo")) return "rust";
  if (combined.includes("sql") || combined.includes("ops") || combined.includes("infra")) return "sql_ops";
  if (combined.includes("ts") || combined.includes("python") || combined.includes("py")) return "ts_python";
  return "general_coding";
}

export function discoverInstalledQ4c1Cartridges(
  cartridgesDir: string,
): readonly InstalledQ4c1CartridgeOnDisk[] {
  const found: InstalledQ4c1CartridgeOnDisk[] = [];
  for (const entry of readSortedDir(cartridgesDir)) {
    const dir = path.join(cartridgesDir, entry);
    const manifestPath = path.join(dir, "cartridge_manifest.json");
    const sumsPath = path.join(dir, "SHA256SUMS");
    if (!isNonEmptyFile(manifestPath) || !isNonEmptyFile(sumsPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      if (parsed["schema"] !== "openagents.psionic.q4c1-cartridge.v1") continue;
      if (parsed["ple_enabled"] !== true || parsed["dn_out_compressed"] !== false) continue;
      if (parsed["density_gu"] !== 1 || parsed["density_dn"] !== 1) continue;
      const shardFile =
        typeof parsed["shard_file"] === "string" && parsed["shard_file"].trim().length > 0
          ? path.basename(parsed["shard_file"])
          : "cartridge.q4c1";
      const shardPath = path.join(dir, shardFile);
      if (!isNonEmptyFile(shardPath)) continue;
      const shardStat = fs.statSync(shardPath);
      const cartridgeId =
        typeof parsed["cartridge_id"] === "string" && parsed["cartridge_id"].trim().length > 0
          ? parsed["cartridge_id"].trim()
          : entry;
      const rawProfile = typeof parsed["profile"] === "string" ? parsed["profile"] : "";
      const padRatio =
        typeof parsed["pad_ratio"] === "number" && Number.isFinite(parsed["pad_ratio"])
          ? parsed["pad_ratio"]
          : 1.0;
      found.push({
        cartridgeId,
        profile: normalizeManifestWorkspaceProfile(cartridgeId, rawProfile),
        cartridgeDir: dir,
        manifestPath,
        shardPath,
        sumsPath,
        shardBytes: shardStat.size,
        padRatio,
        hasSharedDownDelta: parsed["has_shared_down_delta"] === true,
      });
    } catch {
      continue;
    }
  }
  return found;
}

export function resolveWorkspaceQ4c1Profile(cwd: string | undefined): Q4c1WorkspaceProfile {
  if (!cwd) return "ts_python";
  const entries = new Set(readSortedDir(cwd).map((e) => e.toLowerCase()));
  if (entries.has("cargo.toml") || entries.has("rust-toolchain.toml")) {
    return "rust";
  }
  if (
    entries.has("schema.sql") ||
    entries.has("migrations") ||
    entries.has("main.tf") ||
    entries.has("docker-compose.yml")
  ) {
    return "sql_ops";
  }
  if (
    entries.has("package.json") ||
    entries.has("tsconfig.json") ||
    entries.has("pyproject.toml") ||
    entries.has("requirements.txt")
  ) {
    return "ts_python";
  }
  return "general_coding";
}

export function selectWorkspaceQ4c1Cartridge(
  installed: readonly InstalledQ4c1CartridgeOnDisk[],
  profile: Q4c1WorkspaceProfile,
): InstalledQ4c1CartridgeOnDisk | undefined {
  return (
    installed.find((c) => c.profile === profile) ??
    installed.find((c) => c.profile === "ts_python") ??
    installed.find((c) => c.profile === "general_coding") ??
    installed[0]
  );
}

/**
 * Ensure the PQ4A-distilled `OpenAgents/psionic-qwen4-dflash2` companion (`790,326,328` B)
 * is present on disk, auto-healing missing `dflash2/` installs and atomically upgrading
 * legacy `790,326,352`-byte vanilla `RadixArk` base drafters. Non-fatal when offline.
 */
export async function ensurePq4aDflash2Companion(options: {
  readonly homeDir?: string | undefined;
  readonly dflashDir?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly onProgress?: ((msg: string) => void) | undefined;
} = {}): Promise<string | undefined> {
  const homeDir = options.homeDir ?? os.homedir();
  const dflashDir =
    options.dflashDir ??
    path.join(homeDir, ".openagents", "models", QWEN4_MODEL_DIR_NAME, "dflash2");
  const weightsPath = path.join(dflashDir, QWEN4_DFLASH2_COMPANION.fileName);
  const configPath = path.join(dflashDir, QWEN4_DFLASH2_CONFIG_COMPANION.fileName);
  let needsDownload = !isNonEmptyFile(configPath);
  try {
    const st = fs.statSync(weightsPath);
    if (!st.isFile() || st.size <= 0 || st.size === QWEN4_RADIXARK_BASE_DFLASH2_BYTES) {
      needsDownload = true;
    }
  } catch {
    needsDownload = true;
  }
  if (!needsDownload) {
    return dflashDir;
  }
  try {
    const bundledBinDirs = resolveBundledPsionicBinDirs({ env: options.env });
    const swarmBinName = process.platform === "win32" ? "openagents-swarm.exe" : "openagents-swarm";
    const swarmBinaryPath =
      resolveExecutableInDirs(swarmBinName, bundledBinDirs) ?? resolveSwarmBinaryPath();
    const store = new PsionicModelStore({ homeDir, swarmBinaryPath });
    const handleProgress = (ev: PsionicDownloadProgress): void => {
      const pct =
        ev.totalBytes > 0 ? Math.min(100, Math.round((ev.downloadedBytes / ev.totalBytes) * 100)) : 0;
      const src = ev.source ? ` · ${ev.source}` : "";
      options.onProgress?.(`Downloading PQ4A DFlash2 drafter (${pct}%${src})…`);
    };
    store.on("progress", handleProgress);
    try {
      await store.downloadCompanion(QWEN4_DFLASH2_CONFIG_COMPANION);
      await store.downloadCompanion(QWEN4_DFLASH2_COMPANION);
    } finally {
      store.off("progress", handleProgress);
    }
  } catch {
    // Non-fatal if offline or low on disk headroom; fall back to existing DFlash2/MTP/base.
  }
  return isNonEmptyFile(weightsPath) ? dflashDir : options.dflashDir;
}
