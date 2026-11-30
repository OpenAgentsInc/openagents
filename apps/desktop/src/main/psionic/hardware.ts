// Firm reason: 6 (Electron desktop main-process Psionic hardware probe and admission policy in Node.js)

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PsionicModelVariant } from "./catalog.ts";

const execFileAsync = promisify(nodeExecFile);

export type PsionicHardwareVerdict =
  | "LM_HW_OK"
  | "LM_HW_INTEL_MAC"
  | "LM_HW_LOW_RAM_MAC"
  | "LM_HW_NO_GPU"
  | "LM_HW_LOW_VRAM_CUDA";

export type PsionicBackend = "metal" | "cuda" | "none";

/** Raw JSON payload emitted by `psionic-inkling-serve --probe-hw` (#14194). */
export interface PsionicHwProbeRaw {
  ok: boolean;
  backend: string;
  device_name: string;
  unified_memory: boolean;
  system_ram_mb: number;
  working_set_mb: number;
  apple_family: number;
  gpu_vram_total_mb: number;
  gpu_vram_free_mb: number;
  sm_major: number;
  sm_minor: number;
  has_nvrtc: boolean;
  has_ptx: boolean;
  recommended_ctx: number;
  error: string | null;
}

export interface PsionicHardwareReport {
  ok: boolean;
  platform: NodeJS.Platform;
  arch: string;
  binaryPath: string | null;
  backend: PsionicBackend;
  deviceName: string;
  unifiedMemory: boolean;
  systemRamMB: number;
  systemRamGB: number;
  workingSetMB: number;
  appleFamily: number;
  gpuVramTotalMB: number;
  gpuVramTotalGB: number;
  gpuVramFreeMB: number;
  smMajor: number;
  smMinor: number;
  hasNvrtc: boolean;
  hasPtx: boolean;
  recommendedCtx: 8192 | 16384 | 32768;
  freeDiskBytes: number;
  probeError: string | null;
}

export interface PsionicHardwarePolicy {
  verdict: PsionicHardwareVerdict;
  supported: boolean;
  recommendedCtx: 8192 | 16384 | 32768;
  reason: string;
}

export interface PsionicBinaryResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  isPackaged?: boolean;
  repoRoot?: string;
  homeDir?: string;
  existsSync?: (p: string) => boolean;
}

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean },
) => Promise<{ stdout: string; stderr: string }>;

export interface ProbeHardwareOptions extends PsionicBinaryResolveOptions {
  arch?: string;
  diskProbePath?: string;
  totalMemBytes?: number;
  timeoutMs?: number;
  execFileFn?: ExecFileFn;
  statfsSyncFn?: (p: string) => { bavail: number | bigint; bsize: number | bigint };
}

export function psionicExeName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "psionic-inkling-serve.exe" : "psionic-inkling-serve";
}

function defaultIsPackaged(): boolean {
  const proc = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  if (typeof proc.resourcesPath !== "string" || proc.resourcesPath.length === 0) {
    return false;
  }
  return proc.defaultApp !== true;
}

function defaultResourcesPath(): string | undefined {
  const proc = process as NodeJS.Process & { resourcesPath?: string };
  return typeof proc.resourcesPath === "string" && proc.resourcesPath.length > 0
    ? proc.resourcesPath
    : undefined;
}

/**
 * Resolves the `psionic-inkling-serve` binary using the spec §5 search order:
 * 1. `OA_PSIONIC_BIN`
 * 2. `<resourcesPath>/psionic/<exeName>`
 * 3. `<repoRoot>/psionic/build/<exeName>` (when `!isPackaged`)
 * 4. `~/.openagents/bin/<exeName>`
 */
export function resolvePsionicBinary(
  opts: PsionicBinaryResolveOptions = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exeName = psionicExeName(platform);
  const exists = opts.existsSync ?? fs.existsSync;
  const homeDir = opts.homeDir ?? os.homedir();
  const resourcesPath = opts.resourcesPath ?? defaultResourcesPath();
  const isPackaged = opts.isPackaged ?? defaultIsPackaged();

  const candidates: string[] = [];

  const envBin = env.OA_PSIONIC_BIN?.trim();
  if (envBin) {
    candidates.push(envBin);
  }
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "psionic", exeName));
  }
  if (!isPackaged) {
    const repoRoot = opts.repoRoot ?? process.cwd();
    candidates.push(path.join(repoRoot, "psionic", "build", exeName));
  }
  candidates.push(path.join(homeDir, ".openagents", "bin", exeName));

  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves the platform kernel file alongside the sidecar binary:
 * - macOS: `inkling-kernels.metal`
 * - Linux/Windows CUDA: `inkling-kernels-cuda.ptxb` (preferred), then `inkling-kernels-cuda.cu`
 */
export function resolvePsionicKernelsPath(
  binaryPath: string | null,
  opts: PsionicBinaryResolveOptions = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.existsSync ?? fs.existsSync;
  const homeDir = opts.homeDir ?? os.homedir();
  const resourcesPath = opts.resourcesPath ?? defaultResourcesPath();
  const isPackaged = opts.isPackaged ?? defaultIsPackaged();
  const kernelFiles =
    platform === "darwin"
      ? ["inkling-kernels.metal"]
      : ["inkling-kernels-cuda.ptxb", "inkling-kernels-cuda.cu"];

  const candidates: string[] = [];
  const envKernels = env.OA_PSIONIC_KERNELS?.trim();
  if (envKernels) {
    candidates.push(envKernels);
  }
  for (const kernelFile of kernelFiles) {
    if (binaryPath) {
      candidates.push(path.join(path.dirname(binaryPath), kernelFile));
    }
    if (resourcesPath) {
      candidates.push(path.join(resourcesPath, "psionic", kernelFile));
    }
    if (!isPackaged) {
      const repoRoot = opts.repoRoot ?? process.cwd();
      candidates.push(path.join(repoRoot, "psionic", "build", kernelFile));
      if (platform === "darwin") {
        candidates.push(path.join(repoRoot, "psionic", "metal", kernelFile));
      }
    }
    candidates.push(path.join(homeDir, ".openagents", "bin", kernelFile));
  }

  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Queries free disk space in bytes at `targetPath` (walking up to the nearest existing directory).
 */
export function getFreeDiskBytes(
  targetPath: string,
  statfsSyncFn: (p: string) => { bavail: number | bigint; bsize: number | bigint } = fs.statfsSync,
  existsSyncFn: (p: string) => boolean = fs.existsSync,
): number {
  let probe = path.resolve(targetPath);
  while (!existsSyncFn(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) {
      break;
    }
    probe = parent;
  }
  try {
    const stats = statfsSyncFn(probe);
    const bytes = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : 0;
  } catch {
    return 0;
  }
}

function normalizeBackend(raw: string | undefined): PsionicBackend {
  const v = raw?.trim().toLowerCase();
  if (v === "metal" || v === "psionic-metal") {
    return "metal";
  }
  if (v === "cuda" || v === "psionic-cuda") {
    return "cuda";
  }
  return "none";
}

export function recommendContextTokens(
  backend: PsionicBackend,
  systemRamGB: number,
  gpuVramTotalGB: number,
  probedCtx?: number,
): 8192 | 16384 | 32768 {
  if (probedCtx === 32768 || probedCtx === 16384 || probedCtx === 8192) {
    return probedCtx;
  }
  if (backend === "cuda") {
    if (gpuVramTotalGB >= 12) return 32768;
    if (gpuVramTotalGB >= 8) return 16384;
    return 8192;
  }
  if (systemRamGB >= 32) return 32768;
  if (systemRamGB >= 24) return 16384;
  return 8192;
}

export function parseHwProbeJson(stdout: string): PsionicHwProbeRaw | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<PsionicHwProbeRaw>;
    if (typeof parsed !== "object" || parsed === null) return null;
    return {
      ok: Boolean(parsed.ok),
      backend: typeof parsed.backend === "string" ? parsed.backend : "none",
      device_name: typeof parsed.device_name === "string" ? parsed.device_name : "",
      unified_memory: Boolean(parsed.unified_memory),
      system_ram_mb: Number(parsed.system_ram_mb) || 0,
      working_set_mb: Number(parsed.working_set_mb) || 0,
      apple_family: Number(parsed.apple_family) || 0,
      gpu_vram_total_mb: Number(parsed.gpu_vram_total_mb) || 0,
      gpu_vram_free_mb: Number(parsed.gpu_vram_free_mb) || 0,
      sm_major: Number(parsed.sm_major) || 0,
      sm_minor: Number(parsed.sm_minor) || 0,
      has_nvrtc: Boolean(parsed.has_nvrtc),
      has_ptx: Boolean(parsed.has_ptx),
      recommended_ctx: Number(parsed.recommended_ctx) || 0,
      error: typeof parsed.error === "string" && parsed.error.length > 0 ? parsed.error : null,
    };
  } catch {
    return null;
  }
}

export async function probeHardware(
  opts: ProbeHardwareOptions = {},
): Promise<PsionicHardwareReport> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const homeDir = opts.homeDir ?? os.homedir();
  const totalMemBytes = opts.totalMemBytes ?? os.totalmem();
  const osRamMB = Math.round(totalMemBytes / (1024 * 1024));
  const diskProbePath = opts.diskProbePath ?? path.join(homeDir, ".openagents", "models");
  const freeDiskBytes = getFreeDiskBytes(
    diskProbePath,
    opts.statfsSyncFn ?? fs.statfsSync,
    opts.existsSync ?? fs.existsSync,
  );
  const binaryPath = resolvePsionicBinary(opts);

  const fallback = (probeError: string | null): PsionicHardwareReport => {
    const backend: PsionicBackend =
      platform === "darwin" && arch === "arm64" ? "metal" : "none";
    const systemRamGB = Math.round(osRamMB / 1024);
    return {
      ok: backend === "metal",
      platform,
      arch,
      binaryPath,
      backend,
      deviceName: "",
      unifiedMemory: platform === "darwin" && arch === "arm64",
      systemRamMB: osRamMB,
      systemRamGB,
      workingSetMB: 0,
      appleFamily: 0,
      gpuVramTotalMB: 0,
      gpuVramTotalGB: 0,
      gpuVramFreeMB: 0,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: recommendContextTokens(backend, systemRamGB, 0),
      freeDiskBytes,
      probeError,
    };
  };

  if (!binaryPath) {
    return fallback("psionic-inkling-serve binary not found");
  }

  const runExec: ExecFileFn =
    opts.execFileFn ??
    (async (file, args, options) => {
      const res = await execFileAsync(file, [...args], {
        timeout: options.timeout,
        windowsHide: options.windowsHide,
        encoding: "utf8",
      });
      return { stdout: res.stdout, stderr: res.stderr };
    });

  try {
    const { stdout } = await runExec(binaryPath, ["--probe-hw"], {
      timeout: opts.timeoutMs ?? 5000,
      windowsHide: true,
    });
    const raw = parseHwProbeJson(stdout);
    if (!raw) {
      return fallback("psionic-inkling-serve --probe-hw returned invalid JSON");
    }
    const backend = normalizeBackend(raw.backend);
    const systemRamMB = raw.system_ram_mb > 0 ? raw.system_ram_mb : osRamMB;
    const systemRamGB = Math.round(systemRamMB / 1024);
    const gpuVramTotalGB =
      raw.gpu_vram_total_mb > 0 ? Math.round(raw.gpu_vram_total_mb / 1024) : 0;
    const recommendedCtx = recommendContextTokens(
      backend,
      systemRamGB,
      gpuVramTotalGB,
      raw.recommended_ctx,
    );

    return {
      ok: raw.ok,
      platform,
      arch,
      binaryPath,
      backend,
      deviceName: raw.device_name,
      unifiedMemory: raw.unified_memory,
      systemRamMB,
      systemRamGB,
      workingSetMB: raw.working_set_mb,
      appleFamily: raw.apple_family,
      gpuVramTotalMB: raw.gpu_vram_total_mb,
      gpuVramTotalGB,
      gpuVramFreeMB: raw.gpu_vram_free_mb,
      smMajor: raw.sm_major,
      smMinor: raw.sm_minor,
      hasNvrtc: raw.has_nvrtc,
      hasPtx: raw.has_ptx,
      recommendedCtx,
      freeDiskBytes,
      probeError: raw.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback(`psionic-inkling-serve --probe-hw failed: ${message}`);
  }
}

/**
 * Evaluates local Inkling 2 Mini admission verdicts matching `local-model.coax` and spec §5.
 */
export function evaluateHardwarePolicy(
  report: PsionicHardwareReport,
  variant?: Pick<PsionicModelVariant, "name" | "minRamGB" | "minVramGB">,
): PsionicHardwarePolicy {
  const minMacRamGB = variant?.minRamGB ?? 12;
  const minCudaVramGB = variant?.minVramGB ?? 8;
  const label = variant?.name ?? "Inkling 2 Mini";

  if (report.platform === "darwin") {
    if (report.arch !== "arm64") {
      return {
        verdict: "LM_HW_INTEL_MAC",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires Apple Silicon (M-series) with Metal; Intel Macs are not supported.`,
      };
    }
    if (report.systemRamGB < minMacRamGB) {
      return {
        verdict: "LM_HW_LOW_RAM_MAC",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${minMacRamGB} GB unified memory (detected ${report.systemRamGB} GB).`,
      };
    }
    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx: recommendContextTokens("metal", report.systemRamGB, 0, report.recommendedCtx),
      reason: `Apple Silicon Metal ready (${report.systemRamGB} GB unified memory).`,
    };
  }

  if (report.backend === "cuda") {
    if (report.gpuVramTotalGB < minCudaVramGB) {
      return {
        verdict: "LM_HW_LOW_VRAM_CUDA",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${minCudaVramGB} GB NVIDIA CUDA VRAM (detected ${report.gpuVramTotalGB} GB).`,
      };
    }
    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx: recommendContextTokens(
        "cuda",
        report.systemRamGB,
        report.gpuVramTotalGB,
        report.recommendedCtx,
      ),
      reason: `NVIDIA CUDA ready (${report.deviceName || "GPU"}, ${report.gpuVramTotalGB} GB VRAM).`,
    };
  }

  return {
    verdict: "LM_HW_NO_GPU",
    supported: false,
    recommendedCtx: 8192,
    reason:
      report.probeError ??
      `${label} requires an Apple Silicon Mac (Metal) or an NVIDIA CUDA GPU with at least ${minCudaVramGB} GB VRAM.`,
  };
}
