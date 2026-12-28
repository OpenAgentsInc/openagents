// Firm reason: 6 (Electron desktop main-process Psionic hardware probe v2, multi-GPU sysfs/SMI fallback, and admission policy in Node.js #14358)

import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PsionicModelVariant } from "./catalog.ts";
import {
  checkNvidiaDriverFloor,
  isVramContended,
  normalizeGpuDevices,
  normalizeVendor,
  parseNvidiaDriverMajor,
  parseNvidiaSmiCsv,
  probeLinuxSysfsGpus,
  selectPrimaryGpuDevice,
  type ParsedNvidiaSmiResult,
  type PsionicDiagnosticCode,
  type PsionicGpuDevice,
  type PsionicGpuMemoryType,
  type PsionicGpuVendor,
  type PsionicRawGpuDeviceInput,
} from "./hardwareDevices.ts";

const execFileAsync = promisify(nodeExecFile);

export type PsionicHardwareVerdict =
  | "LM_HW_OK"
  | "LM_HW_INTEL_MAC"
  | "LM_HW_LOW_RAM_MAC"
  | "LM_HW_NO_GPU"
  | "LM_HW_LOW_VRAM_CUDA";

export type PsionicBackend = "metal" | "cuda" | "none";

export {
  checkNvidiaDriverFloor,
  isVramContended,
  normalizeGpuDevices,
  parseNvidiaDriverMajor,
  parseNvidiaSmiCsv,
  probeLinuxSysfsGpus,
  selectPrimaryGpuDevice,
  type ParsedNvidiaSmiResult,
  type PsionicDiagnosticCode,
  type PsionicGpuDevice,
  type PsionicGpuMemoryType,
  type PsionicGpuVendor,
  type PsionicRawGpuDeviceInput,
};

/** Raw per-device entry emitted by `psionic-qwen4-serve --probe-hw` schema v2. */
export interface PsionicHwProbeDeviceRaw {
  index?: number;
  vendor?: string;
  name?: string;
  device_name?: string;
  pci_device_id?: string;
  pciDeviceId?: string;
  memory_type?: string;
  memoryType?: string;
  vram_total_mb?: number;
  vramTotalMB?: number;
  vram_free_mb?: number;
  vramFreeMB?: number;
  vram_used_by_others_mb?: number;
  vramUsedByOthersMB?: number;
  gtt_total_mb?: number;
  lmem_total_mb?: number;
  gpu_metrics_format_rev?: number;
  compute_units?: number;
  sm_major?: number;
  smMajor?: number;
  sm_minor?: number;
  smMinor?: number;
  apple_family?: number;
  appleFamily?: number;
  integrated_igpu?: boolean;
  integratedIgpu?: boolean;
  interconnect_rank?: number;
  interconnectRank?: number;
  driver_version?: string | null;
}

/** Raw JSON payload emitted by `psionic-qwen4-serve --probe-hw` or `psionic-inkling-serve --probe-hw` (#14194, #14358). */
export interface PsionicHwProbeRaw {
  schema_version?: number;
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
  driver_version?: string | null;
  cuda_driver_floor_ok?: boolean;
  devices?: ReadonlyArray<PsionicHwProbeDeviceRaw>;
  error: string | null;
}

export interface PsionicHardwareReport {
  schemaVersion?: 2;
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
  osFreeHeadroomMB?: number;
  osFreeHeadroomGiB?: number;
  driverVersion?: string | null;
  cudaDriverFloorOk?: boolean;
  devices?: ReadonlyArray<PsionicGpuDevice>;
  probeError: string | null;
}

export interface PsionicHardwareReportV2 extends PsionicHardwareReport {
  schemaVersion: 2;
  driverVersion: string | null;
  cudaDriverFloorOk: boolean;
  devices: ReadonlyArray<PsionicGpuDevice>;
}

export interface PsionicHardwarePolicy {
  verdict: PsionicHardwareVerdict;
  supported: boolean;
  recommendedCtx: 8192 | 16384 | 32768;
  reason: string;
}

export interface PsionicBinaryResolveOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  isPackaged?: boolean;
  repoRoot?: string | null;
  homeDir?: string;
  allowDevWorktreeFallback?: boolean;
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
  drmRootPath?: string;
  readdirSyncFn?: (p: string) => string[];
  readFileSyncFn?: (p: string) => Buffer | string;
  rawDevices?: ReadonlyArray<PsionicRawGpuDeviceInput>;
  includeUmaHeadroom?: boolean;
  osFreeHeadroomMB?: number;
  vmStatStdout?: string;
  safetyReserveBytes?: number;
}

export interface UmaHeadroomSample {
  readonly pageSizeBytes: number;
  readonly freePages: number;
  readonly inactivePages: number;
  readonly speculativePages: number;
  readonly reclaimableBytes: number;
  readonly safetyReserveBytes: number;
  readonly osFreeHeadroomBytes: number;
  readonly osFreeHeadroomMB: number;
  readonly osFreeHeadroomGiB: number;
}

const DEV_PSIONIC_WORKTREE_ROOT = "/Users/christopherdavid/work/psionic";
const MAX_OS_FALLBACK_TIMEOUT_MS = 3000;
const MIB = 1024 * 1024;

export function psionicExeName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "psionic-inkling-serve.exe" : "psionic-inkling-serve";
}

export function psionicQwen4ExeName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "psionic-qwen4-serve.exe" : "psionic-qwen4-serve";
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
  if (!isPackaged && opts.repoRoot !== null) {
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
 * Resolves the hardware-probe sidecar binary decoupled from `psionic-inkling-serve` (#14358):
 * 1. `OA_PSIONIC_QWEN4_BIN`
 * 2. `<resourcesPath>/psionic/psionic-qwen4-serve(.exe)` (and `<resourcesPath>/psionic/<platform>-<arch>/...`)
 * 3. `<repoRoot>/psionic/build/psionic-qwen4-serve(.exe)` (and `/Users/christopherdavid/work/psionic/psionic/build/psionic-qwen4-serve` in unpackaged dev runs when allowed)
 * 4. `~/.openagents/bin/psionic-qwen4-serve(.exe)`
 * 5. Legacy fallback: `resolvePsionicBinary(opts)` (`psionic-inkling-serve`).
 */
export function resolvePsionicProbeBinary(
  opts: PsionicBinaryResolveOptions = {},
): string | null {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? process.env;
  const qwenExe = psionicQwen4ExeName(platform);
  const exists = opts.existsSync ?? fs.existsSync;
  const homeDir = opts.homeDir ?? os.homedir();
  const resourcesPath = opts.resourcesPath ?? defaultResourcesPath();
  const isPackaged = opts.isPackaged ?? defaultIsPackaged();
  const targetSlug = `${platform}-${arch}`;

  const candidates: string[] = [];

  const envQwenBin = env.OA_PSIONIC_QWEN4_BIN?.trim();
  if (envQwenBin) {
    candidates.push(envQwenBin);
  }
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, "psionic", qwenExe));
    candidates.push(path.join(resourcesPath, "psionic", targetSlug, qwenExe));
  }
  if (!isPackaged) {
    if (opts.repoRoot !== null) {
      const repoRoot = opts.repoRoot ?? process.cwd();
      candidates.push(path.join(repoRoot, "psionic", "build", qwenExe));
      candidates.push(path.join(repoRoot, "psionic", "build", `stage-${targetSlug}`, qwenExe));
    }
    const allowDevFallback =
      platform !== "win32" && (opts.allowDevWorktreeFallback ?? opts.repoRoot !== null);
    if (allowDevFallback) {
      candidates.push(path.join(DEV_PSIONIC_WORKTREE_ROOT, "psionic", "build", qwenExe));
    }
  }
  candidates.push(path.join(homeDir, ".openagents", "bin", qwenExe));

  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return resolvePsionicBinary(opts);
}

/**
 * Resolves the platform kernel file alongside the sidecar binary for Metal or CUDA.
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
  const legacyStem = ["inkling", "kernels"].join("-");
  const kernelFiles =
    platform === "darwin"
      ? [`${legacyStem}.metal`]
      : [`${legacyStem}-cuda.ptxb`, `${legacyStem}-cuda.cu`];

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
    if (!isPackaged && opts.repoRoot !== null) {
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
    const parsed = JSON.parse(trimmed) as Partial<PsionicHwProbeRaw> & {
      schemaVersion?: unknown;
      driverVersion?: unknown;
      cudaDriverFloorOk?: unknown;
    };
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const driverVersionRaw = parsed.driver_version ?? parsed.driverVersion;
    const driverVersion =
      typeof driverVersionRaw === "string" && driverVersionRaw.trim().length > 0
        ? driverVersionRaw.trim()
        : null;
    const rawSchemaVer = parsed.schema_version ?? parsed.schemaVersion;
    const rawFloorOk = parsed.cuda_driver_floor_ok ?? parsed.cudaDriverFloorOk;

    return {
      ...(typeof rawSchemaVer === "number" ? { schema_version: rawSchemaVer } : {}),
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
      driver_version: driverVersion,
      ...(typeof rawFloorOk === "boolean" ? { cuda_driver_floor_ok: rawFloorOk } : {}),
      ...(Array.isArray(parsed.devices) ? { devices: parsed.devices } : {}),
      error: typeof parsed.error === "string" && parsed.error.length > 0 ? parsed.error : null,
    };
  } catch {
    return null;
  }
}

function inferAppleFamilyFromBrand(brand: string): number {
  if (/\bM[3-9]\b/i.test(brand)) return 9;
  if (/\bM2\b/i.test(brand)) return 8;
  if (/\bM1\b/i.test(brand)) return 7;
  return 0;
}

function mapRawProbeDevice(d: PsionicHwProbeDeviceRaw, fallbackIdx: number): PsionicRawGpuDeviceInput {
  const pci = d.pci_device_id ?? d.pciDeviceId;
  return {
    index: typeof d.index === "number" ? d.index : fallbackIdx,
    ...(typeof d.vendor === "string" ? { vendor: d.vendor } : {}),
    name:
      typeof d.name === "string" && d.name.trim().length > 0
        ? d.name.trim()
        : typeof d.device_name === "string"
          ? d.device_name.trim()
          : "GPU",
    ...(typeof pci === "string" && pci.length > 0 ? { pciDeviceId: pci } : {}),
    ...(typeof (d.memory_type ?? d.memoryType) === "string"
      ? { memoryType: (d.memory_type ?? d.memoryType)! }
      : {}),
    vramTotalMB: Number(d.vram_total_mb ?? d.vramTotalMB) || 0,
    vramFreeMB: Number(d.vram_free_mb ?? d.vramFreeMB) || 0,
    ...(d.vram_used_by_others_mb !== undefined || d.vramUsedByOthersMB !== undefined
      ? { vramUsedByOthersMB: Number(d.vram_used_by_others_mb ?? d.vramUsedByOthersMB) || 0 }
      : {}),
    ...(d.gtt_total_mb !== undefined ? { gttTotalMB: Number(d.gtt_total_mb) || 0 } : {}),
    ...(d.lmem_total_mb !== undefined ? { lmemTotalMB: Number(d.lmem_total_mb) || 0 } : {}),
    ...(d.gpu_metrics_format_rev !== undefined
      ? { gpuMetricsFormatRev: Number(d.gpu_metrics_format_rev) || 0 }
      : {}),
    ...(d.compute_units !== undefined ? { computeUnits: Number(d.compute_units) || 0 } : {}),
    smMajor: Number(d.sm_major ?? d.smMajor) || 0,
    smMinor: Number(d.sm_minor ?? d.smMinor) || 0,
    appleFamily: Number(d.apple_family ?? d.appleFamily) || 0,
    ...(typeof (d.integrated_igpu ?? d.integratedIgpu) === "boolean"
      ? { integratedIgpu: Boolean(d.integrated_igpu ?? d.integratedIgpu) }
      : {}),
    ...(typeof (d.interconnect_rank ?? d.interconnectRank) === "number"
      ? { interconnectRank: Number(d.interconnect_rank ?? d.interconnectRank) }
      : {}),
    ...(d.driver_version !== undefined ? { driverVersion: d.driver_version } : {}),
  };
}

const GIB_BYTES = 1024 ** 3;

export function parseDarwinVmStatHeadroom(
  vmStatStdout: string,
  systemRamBytes: number,
  opts?: {
    readonly pageSizeBytes?: number | undefined;
    readonly safetyReserveBytes?: number | undefined;
  },
): UmaHeadroomSample | null {
  const text = vmStatStdout.trim();
  if (!text) return null;

  const headerMatch = /page size of\s+(\d+)\s+bytes/i.exec(text);
  const parsedHeaderPageSize = headerMatch ? Number.parseInt(headerMatch[1]!, 10) : 0;
  const pageSizeBytes =
    opts?.pageSizeBytes && opts.pageSizeBytes > 0
      ? opts.pageSizeBytes
      : parsedHeaderPageSize > 0
        ? parsedHeaderPageSize
        : 16_384;

  const readPageCount = (label: string): number | null => {
    const re = new RegExp(`^\\s*${label}\\s*:\\s*([\\d,]+)\\.?\\s*$`, "im");
    const m = re.exec(text);
    if (!m) return null;
    const val = Number.parseInt(m[1]!.replaceAll(",", ""), 10);
    return Number.isFinite(val) && val >= 0 ? val : null;
  };

  const freePages = readPageCount("Pages free");
  const inactivePages = readPageCount("Pages inactive");
  const speculativePages = readPageCount("Pages speculative") ?? 0;
  if (freePages === null && inactivePages === null) {
    return null;
  }

  const fPages = freePages ?? 0;
  const iPages = inactivePages ?? 0;
  const reclaimableBytes = (fPages + iPages + speculativePages) * pageSizeBytes;
  const defaultReserve =
    systemRamBytes > 0
      ? Math.min(4 * GIB_BYTES, Math.round(systemRamBytes * 0.0625))
      : 2 * GIB_BYTES;
  const safetyReserveBytes = Math.max(0, opts?.safetyReserveBytes ?? defaultReserve);
  const unclampedFree = Math.max(0, reclaimableBytes - safetyReserveBytes);
  const osFreeHeadroomBytes =
    systemRamBytes > 0 ? Math.min(systemRamBytes, unclampedFree) : unclampedFree;
  const osFreeHeadroomMB = Math.round(osFreeHeadroomBytes / MIB);
  const osFreeHeadroomGiB = Number((osFreeHeadroomBytes / GIB_BYTES).toFixed(2));

  return {
    pageSizeBytes,
    freePages: fPages,
    inactivePages: iPages,
    speculativePages,
    reclaimableBytes,
    safetyReserveBytes,
    osFreeHeadroomBytes,
    osFreeHeadroomMB,
    osFreeHeadroomGiB,
  };
}

export async function sampleDarwinUmaHeadroom(opts: {
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly systemRamBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly execFileFn?: ExecFileFn | undefined;
  readonly vmStatStdout?: string | undefined;
  readonly safetyReserveBytes?: number | undefined;
} = {}): Promise<UmaHeadroomSample | null> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  if (platform !== "darwin" || arch !== "arm64") {
    return null;
  }
  const systemRamBytes = opts.systemRamBytes ?? os.totalmem();
  const timeout = Math.max(250, Math.min(opts.timeoutMs ?? 2_000, MAX_OS_FALLBACK_TIMEOUT_MS));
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

  if (typeof opts.vmStatStdout === "string") {
    return parseDarwinVmStatHeadroom(opts.vmStatStdout, systemRamBytes, {
      safetyReserveBytes: opts.safetyReserveBytes,
    });
  }

  try {
    const { stdout } = await runExec("vm_stat", [], {
      timeout,
      windowsHide: true,
    });
    let explicitPageSize: number | undefined;
    if (!/page size of\s+\d+\s+bytes/i.test(stdout)) {
      try {
        const pageRes = await runExec("sysctl", ["-n", "hw.pagesize"], {
          timeout,
          windowsHide: true,
        });
        const parsedPage = Number.parseInt(pageRes.stdout.trim(), 10);
        if (Number.isFinite(parsedPage) && parsedPage > 0) {
          explicitPageSize = parsedPage;
        }
      } catch {
        // default 16384 arm64 page size
      }
    }
    return parseDarwinVmStatHeadroom(stdout, systemRamBytes, {
      pageSizeBytes: explicitPageSize,
      safetyReserveBytes: opts.safetyReserveBytes,
    });
  } catch {
    return null;
  }
}

function attachHeadroomFields(
  report: PsionicHardwareReportV2,
  headroomMB: number | undefined,
): PsionicHardwareReportV2 {
  if (headroomMB !== undefined && Number.isFinite(headroomMB) && headroomMB >= 0) {
    const roundedMB = Math.round(headroomMB);
    const gib = Number((roundedMB / 1024).toFixed(2));
    return {
      ...report,
      osFreeHeadroomMB: roundedMB,
      osFreeHeadroomGiB: gib,
    };
  }
  if (report.backend === "cuda" && report.gpuVramFreeMB > 0) {
    const roundedMB = Math.round(report.gpuVramFreeMB);
    return {
      ...report,
      osFreeHeadroomMB: roundedMB,
      osFreeHeadroomGiB: Number((roundedMB / 1024).toFixed(2)),
    };
  }
  return report;
}

export async function probeHardwareWithUmaHeadroom(
  opts: ProbeHardwareOptions = {},
): Promise<PsionicHardwareReportV2> {
  return await probeHardware({
    ...opts,
    includeUmaHeadroom: true,
  });
}

/**
 * Post-binary hardware re-pricing hook (#15121): re-evaluates native sidecar `--probe-hw`
 * and live UMA `vm_stat` headroom after `ensurePsionicReleaseBinaries()` completes,
 * before Quickstart commits multi-GB model weight downloads.
 */
export async function reprobeHardwareAfterBinaryInstall(
  opts: ProbeHardwareOptions & {
    readonly onRepriced?: ((report: PsionicHardwareReportV2) => void) | undefined;
  } = {},
): Promise<PsionicHardwareReportV2> {
  const { onRepriced, ...probeOpts } = opts;
  const report = await probeHardwareWithUmaHeadroom(probeOpts);
  onRepriced?.(report);
  return report;
}

export async function probeHardware(
  opts: ProbeHardwareOptions = {},
): Promise<PsionicHardwareReportV2> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const homeDir = opts.homeDir ?? os.homedir();
  const totalMemBytes = opts.totalMemBytes ?? os.totalmem();
  const osRamMB = Math.round(totalMemBytes / MIB);
  const diskProbePath = opts.diskProbePath ?? path.join(homeDir, ".openagents", "models");
  const freeDiskBytes = getFreeDiskBytes(
    diskProbePath,
    opts.statfsSyncFn ?? fs.statfsSync,
    opts.existsSync ?? fs.existsSync,
  );
  const binaryPath = resolvePsionicProbeBinary({ ...opts, platform, arch });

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

  const osFallbackTimeoutMs = Math.max(
    250,
    Math.min(opts.timeoutMs ?? 2500, MAX_OS_FALLBACK_TIMEOUT_MS),
  );

  const probeViaOsFallback = async (
    priorProbeError: string | null,
  ): Promise<PsionicHardwareReportV2> => {
    const systemRamMB = osRamMB;
    const systemRamGB = Math.round(systemRamMB / 1024);

    if (platform === "darwin") {
      if (arch !== "arm64") {
        return {
          schemaVersion: 2,
          ok: false,
          platform,
          arch,
          binaryPath,
          backend: "none",
          deviceName: "",
          unifiedMemory: false,
          systemRamMB,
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
          recommendedCtx: 8192,
          freeDiskBytes,
          driverVersion: null,
          cudaDriverFloorOk: true,
          devices: [],
          probeError: priorProbeError,
        };
      }

      let cpuBrand = "Apple Silicon";
      try {
        const { stdout } = await runExec("sysctl", ["-n", "machdep.cpu.brand_string"], {
          timeout: osFallbackTimeoutMs,
          windowsHide: true,
        });
        const trimmed = stdout.trim();
        if (trimmed.length > 0 && !trimmed.startsWith("{")) {
          cpuBrand = trimmed;
        }
      } catch {
        // Keep generic "Apple Silicon" brand when sysctl is unavailable in sandboxed tests.
      }

      const workingSetMB = Math.round(systemRamMB * 0.75);
      const appleFamily = inferAppleFamilyFromBrand(cpuBrand);
      const devices = normalizeGpuDevices({
        rawDevices: opts.rawDevices ?? [
          {
            index: 0,
            vendor: "apple",
            name: cpuBrand,
            memoryType: "unified",
            vramTotalMB: systemRamMB,
            vramFreeMB: workingSetMB,
            appleFamily,
          },
        ],
        platform,
        arch,
        systemRamMB,
        driverVersion: null,
      });

      return {
        schemaVersion: 2,
        ok: true,
        platform,
        arch,
        binaryPath,
        backend: "metal",
        deviceName: cpuBrand,
        unifiedMemory: true,
        systemRamMB,
        systemRamGB,
        workingSetMB,
        appleFamily,
        gpuVramTotalMB: 0,
        gpuVramTotalGB: 0,
        gpuVramFreeMB: 0,
        smMajor: 0,
        smMinor: 0,
        hasNvrtc: false,
        hasPtx: false,
        recommendedCtx: recommendContextTokens("metal", systemRamGB, 0),
        freeDiskBytes,
        driverVersion: null,
        cudaDriverFloorOk: true,
        devices,
        probeError: priorProbeError,
      };
    }

    let smiDriverVersion: string | null = null;
    let smiDevices: ReadonlyArray<PsionicRawGpuDeviceInput> = [];
    if (!opts.rawDevices && (platform === "linux" || platform === "win32")) {
      try {
        const { stdout } = await runExec(
          "nvidia-smi",
          [
            "--query-gpu=index,name,memory.total,memory.free,compute_cap,driver_version",
            "--format=csv,noheader,nounits",
          ],
          {
            timeout: osFallbackTimeoutMs,
            windowsHide: true,
          },
        );
        const parsedSmi = parseNvidiaSmiCsv(stdout);
        smiDriverVersion = parsedSmi.driverVersion;
        smiDevices = parsedSmi.devices;
      } catch {
        // nvidia-smi absent on non-NVIDIA or driverless hosts; continue to sysfs.
      }
    }

    const sysfsDevices =
      !opts.rawDevices && platform === "linux"
        ? probeLinuxSysfsGpus({
            drmRootPath: opts.drmRootPath,
            readdirSyncFn: opts.readdirSyncFn,
            readFileSyncFn: opts.readFileSyncFn,
          })
        : [];

    let combinedRaw: ReadonlyArray<PsionicRawGpuDeviceInput>;
    if (opts.rawDevices) {
      combinedRaw = opts.rawDevices;
    } else if (smiDevices.length > 0) {
      // Keep nvidia-smi authoritative for NVIDIA cards while merging non-NVIDIA DRM cards (e.g. secondary AMD/Intel iGPUs).
      const sysfsNvidiaPci = sysfsDevices
        .filter((d) => normalizeVendor(d.vendor, d.name) === "nvidia" && d.pciDeviceId)
        .map((d) => d.pciDeviceId!);
      const enrichedSmi = smiDevices.map((d, i) =>
        !d.pciDeviceId && sysfsNvidiaPci[i] ? { ...d, pciDeviceId: sysfsNvidiaPci[i] } : d,
      );
      const nonNvidiaSysfs = sysfsDevices.filter(
        (d) => normalizeVendor(d.vendor, d.name) !== "nvidia",
      );
      combinedRaw = [...enrichedSmi, ...nonNvidiaSysfs];
    } else {
      combinedRaw = sysfsDevices;
    }

    const devices = normalizeGpuDevices({
      rawDevices: combinedRaw,
      platform,
      arch,
      systemRamMB,
      driverVersion: smiDriverVersion,
    });
    const primary = selectPrimaryGpuDevice(devices);

    if (primary && primary.vendor === "nvidia") {
      const floor = checkNvidiaDriverFloor({
        driverVersion: smiDriverVersion,
        smMajor: primary.smMajor,
        platform,
      });
      const isUnified = primary.memoryType === "unified";
      const workingSetMB = isUnified ? primary.vramFreeMB : 0;
      const gpuVramTotalMB = primary.vramTotalMB;
      const gpuVramTotalGB = gpuVramTotalMB > 0 ? Math.round(gpuVramTotalMB / 1024) : 0;
      const effectiveCtxVramGB = isUnified
        ? Math.round(workingSetMB / 1024)
        : gpuVramTotalGB;
      return {
        schemaVersion: 2,
        ok: floor.ok,
        platform,
        arch,
        binaryPath,
        backend: "cuda",
        deviceName: primary.name,
        unifiedMemory: isUnified,
        systemRamMB,
        systemRamGB,
        workingSetMB,
        appleFamily: 0,
        gpuVramTotalMB,
        gpuVramTotalGB,
        gpuVramFreeMB: primary.vramFreeMB,
        smMajor: primary.smMajor,
        smMinor: primary.smMinor,
        hasNvrtc: false,
        hasPtx: true,
        recommendedCtx: recommendContextTokens("cuda", systemRamGB, effectiveCtxVramGB),
        freeDiskBytes,
        driverVersion: smiDriverVersion,
        cudaDriverFloorOk: floor.ok,
        devices,
        probeError: priorProbeError,
      };
    }

    return {
      schemaVersion: 2,
      ok: false,
      platform,
      arch,
      binaryPath,
      backend: "none",
      deviceName: primary?.name ?? "",
      unifiedMemory: primary?.memoryType === "unified",
      systemRamMB,
      systemRamGB,
      workingSetMB: 0,
      appleFamily: 0,
      gpuVramTotalMB: primary?.vramTotalMB ?? 0,
      gpuVramTotalGB: primary && primary.vramTotalMB > 0 ? Math.round(primary.vramTotalMB / 1024) : 0,
      gpuVramFreeMB: primary?.vramFreeMB ?? 0,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: recommendContextTokens("none", systemRamGB, 0),
      freeDiskBytes,
      driverVersion: smiDriverVersion,
      cudaDriverFloorOk: true,
      devices,
      probeError: priorProbeError,
    };
  };

  const resolveOptionalHeadroomMB = async (
    systemRamMB: number,
  ): Promise<number | undefined> => {
    if (typeof opts.osFreeHeadroomMB === "number" && opts.osFreeHeadroomMB >= 0) {
      return opts.osFreeHeadroomMB;
    }
    if (!opts.includeUmaHeadroom && opts.vmStatStdout === undefined) {
      return undefined;
    }
    if (platform === "darwin" && arch === "arm64") {
      const sample = await sampleDarwinUmaHeadroom({
        platform,
        arch,
        systemRamBytes: systemRamMB * MIB,
        timeoutMs: osFallbackTimeoutMs,
        execFileFn: runExec,
        vmStatStdout: opts.vmStatStdout,
        safetyReserveBytes: opts.safetyReserveBytes,
      });
      if (sample) {
        return sample.osFreeHeadroomMB;
      }
      const fallbackFreeMB = Math.round(os.freemem() / MIB);
      if (fallbackFreeMB > 0) {
        return fallbackFreeMB;
      }
    }
    return undefined;
  };

  if (!binaryPath) {
    const base = await probeViaOsFallback(null);
    const headroomMB = await resolveOptionalHeadroomMB(base.systemRamMB);
    return attachHeadroomFields(base, headroomMB);
  }

  const binaryLabel = path.basename(binaryPath);
  try {
    const { stdout } = await runExec(binaryPath, ["--probe-hw"], {
      timeout: opts.timeoutMs ?? 5000,
      windowsHide: true,
    });
    const raw = parseHwProbeJson(stdout);
    if (!raw) {
      const fallback = await probeViaOsFallback(`${binaryLabel} --probe-hw returned invalid JSON`);
      const headroomMB = await resolveOptionalHeadroomMB(fallback.systemRamMB);
      return attachHeadroomFields(fallback, headroomMB);
    }

    const backend = normalizeBackend(raw.backend);
    const systemRamMB = raw.system_ram_mb > 0 ? raw.system_ram_mb : osRamMB;
    const systemRamGB = Math.round(systemRamMB / 1024);

    if (backend === "none" && (!raw.devices || raw.devices.length === 0) && platform !== "darwin") {
      const fallback = await probeViaOsFallback(raw.error);
      const headroomMB = await resolveOptionalHeadroomMB(fallback.systemRamMB);
      return attachHeadroomFields(fallback, headroomMB);
    }

    let rawDeviceInputs: ReadonlyArray<PsionicRawGpuDeviceInput>;
    if (opts.rawDevices && opts.rawDevices.length > 0) {
      rawDeviceInputs = opts.rawDevices;
    } else if (raw.devices && raw.devices.length > 0) {
      rawDeviceInputs = raw.devices.map((d, idx) => mapRawProbeDevice(d, idx));
    } else if (backend === "metal") {
      rawDeviceInputs = [
        {
          index: 0,
          vendor: "apple",
          name: raw.device_name || "Apple Silicon",
          memoryType: "unified",
          vramTotalMB: systemRamMB,
          vramFreeMB: raw.working_set_mb > 0 ? raw.working_set_mb : Math.round(systemRamMB * 0.75),
          appleFamily: raw.apple_family,
        },
      ];
    } else if (backend === "cuda") {
      const extraSysfs =
        platform === "linux" && (opts.drmRootPath || opts.readdirSyncFn)
          ? probeLinuxSysfsGpus({
              drmRootPath: opts.drmRootPath,
              readdirSyncFn: opts.readdirSyncFn,
              readFileSyncFn: opts.readFileSyncFn,
            }).filter((d) => normalizeVendor(d.vendor, d.name) !== "nvidia")
          : [];
      rawDeviceInputs = [
        {
          index: 0,
          vendor: "nvidia",
          name: raw.device_name || "NVIDIA GPU",
          ...(raw.unified_memory ? { memoryType: "unified" } : {}),
          vramTotalMB: raw.gpu_vram_total_mb,
          vramFreeMB: raw.gpu_vram_free_mb,
          smMajor: raw.sm_major,
          smMinor: raw.sm_minor,
          driverVersion: raw.driver_version ?? null,
        },
        ...extraSysfs,
      ];
    } else {
      rawDeviceInputs = [];
    }

    const driverVersion = raw.driver_version ?? null;
    const devices = normalizeGpuDevices({
      rawDevices: rawDeviceInputs,
      platform,
      arch,
      systemRamMB,
      driverVersion,
    });
    const primary = selectPrimaryGpuDevice(devices);

    const unifiedMemory =
      raw.unified_memory ||
      (backend === "cuda" && primary?.memoryType === "unified") ||
      (platform === "darwin" && arch === "arm64");

    const effectiveGpuVramTotalMB =
      backend === "cuda"
        ? raw.gpu_vram_total_mb > 0
          ? raw.gpu_vram_total_mb
          : primary?.vramTotalMB ?? 0
        : raw.gpu_vram_total_mb;
    const effectiveGpuVramFreeMB =
      backend === "cuda"
        ? raw.gpu_vram_free_mb > 0
          ? raw.gpu_vram_free_mb
          : primary?.vramFreeMB ?? 0
        : raw.gpu_vram_free_mb;
    const effectiveWorkingSetMB =
      raw.working_set_mb > 0
        ? raw.working_set_mb
        : backend === "cuda" && unifiedMemory
          ? effectiveGpuVramFreeMB
          : 0;
    const gpuVramTotalGB =
      effectiveGpuVramTotalMB > 0 ? Math.round(effectiveGpuVramTotalMB / 1024) : 0;

    const effectiveSmMajor = raw.sm_major > 0 ? raw.sm_major : primary?.smMajor ?? 0;
    const effectiveSmMinor = raw.sm_minor > 0 ? raw.sm_minor : primary?.smMinor ?? 0;
    const floor =
      backend === "cuda"
        ? checkNvidiaDriverFloor({
            driverVersion,
            smMajor: effectiveSmMajor,
            platform,
          })
        : { ok: true };
    const cudaDriverFloorOk =
      typeof raw.cuda_driver_floor_ok === "boolean"
        ? raw.cuda_driver_floor_ok && floor.ok
        : floor.ok;

    const recommendedCtx = recommendContextTokens(
      backend,
      systemRamGB,
      backend === "cuda" && unifiedMemory
        ? Math.round(effectiveWorkingSetMB / 1024)
        : gpuVramTotalGB,
      raw.recommended_ctx,
    );

    const headroomMB = await resolveOptionalHeadroomMB(systemRamMB);
    return attachHeadroomFields(
      {
        schemaVersion: 2,
        ok: raw.ok && cudaDriverFloorOk,
        platform,
        arch,
        binaryPath,
        backend,
        deviceName: raw.device_name || primary?.name || "",
        unifiedMemory,
        systemRamMB,
        systemRamGB,
        workingSetMB: effectiveWorkingSetMB,
        appleFamily: raw.apple_family || primary?.appleFamily || 0,
        gpuVramTotalMB: effectiveGpuVramTotalMB,
        gpuVramTotalGB,
        gpuVramFreeMB: effectiveGpuVramFreeMB,
        smMajor: effectiveSmMajor,
        smMinor: effectiveSmMinor,
        hasNvrtc: raw.has_nvrtc,
        hasPtx: raw.has_ptx,
        recommendedCtx,
        freeDiskBytes,
        driverVersion,
        cudaDriverFloorOk,
        devices,
        probeError: raw.error,
      },
      headroomMB,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const fallback = await probeViaOsFallback(`${binaryLabel} --probe-hw failed: ${message}`);
    const headroomMB = await resolveOptionalHeadroomMB(fallback.systemRamMB);
    return attachHeadroomFields(fallback, headroomMB);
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
    if (report.cudaDriverFloorOk === false) {
      const minDrv = report.smMajor >= 12 ? 570 : 535;
      return {
        verdict: "LM_HW_NO_GPU",
        supported: false,
        recommendedCtx: 8192,
        reason: `NVIDIA driver ${report.driverVersion ?? "installed"} is too old for ${label} (requires driver ${minDrv}+).`,
      };
    }
    const effectiveCudaGB = report.unifiedMemory
      ? Math.round(
          (report.workingSetMB > 0 ? report.workingSetMB : report.systemRamMB * 0.75) / 1024,
        )
      : report.gpuVramTotalGB;
    if (effectiveCudaGB < minCudaVramGB) {
      return {
        verdict: "LM_HW_LOW_VRAM_CUDA",
        supported: false,
        recommendedCtx: 8192,
        reason: `${label} requires at least ${minCudaVramGB} GB NVIDIA CUDA VRAM (detected ${effectiveCudaGB} GB).`,
      };
    }
    return {
      verdict: "LM_HW_OK",
      supported: true,
      recommendedCtx: recommendContextTokens(
        "cuda",
        report.systemRamGB,
        effectiveCudaGB,
        report.recommendedCtx,
      ),
      reason: report.unifiedMemory
        ? `NVIDIA CUDA unified memory ready (${report.deviceName || "GPU"}, ${report.systemRamGB} GB unified memory).`
        : `NVIDIA CUDA ready (${report.deviceName || "GPU"}, ${report.gpuVramTotalGB} GB VRAM).`,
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
