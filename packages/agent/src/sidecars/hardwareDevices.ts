// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14358)
import fs from "node:fs";
import path from "node:path";

export type PsionicGpuVendor = "apple" | "nvidia" | "amd" | "intel" | "unknown";

export type PsionicGpuMemoryType = "discrete" | "unified" | "none";

export type PsionicDiagnosticCode =
  | "driver_too_old"
  | "windows_driver_update_required"
  | "amd_unified_apu_detected"
  | "amd_discrete_detected"
  | "intel_arc_detected"
  | null;

export interface PsionicGpuDevice {
  readonly index: number;
  readonly vendor: PsionicGpuVendor;
  readonly name: string;
  readonly pciDeviceId?: string;
  readonly memoryType: PsionicGpuMemoryType;
  readonly vramTotalMB: number;
  readonly vramFreeMB: number;
  readonly vramUsedByOthersMB: number;
  readonly contentionWarning: boolean;
  readonly smMajor: number;
  readonly smMinor: number;
  readonly appleFamily: number;
  readonly integratedIgpu: boolean;
  readonly interconnectRank: number;
  readonly supportedByEngine: boolean;
  readonly diagnosticCode: PsionicDiagnosticCode;
}

export interface PsionicRawGpuDeviceInput {
  readonly index?: number;
  readonly vendor?: PsionicGpuVendor | string;
  readonly name?: string;
  readonly pciDeviceId?: string;
  readonly memoryType?: PsionicGpuMemoryType | string;
  readonly vramTotalMB?: number;
  readonly vramFreeMB?: number;
  readonly vramUsedByOthersMB?: number;
  readonly gttTotalMB?: number;
  readonly gttFreeMB?: number;
  readonly lmemTotalMB?: number;
  readonly gpuMetricsFormatRev?: number;
  readonly computeUnits?: number;
  readonly smMajor?: number;
  readonly smMinor?: number;
  readonly appleFamily?: number;
  readonly integratedIgpu?: boolean;
  readonly interconnectRank?: number;
  readonly driverVersion?: string | null;
}

export interface ParsedNvidiaSmiResult {
  readonly driverVersion: string | null;
  readonly devices: ReadonlyArray<PsionicRawGpuDeviceInput>;
}

const MIB = 1024 * 1024;

export function normalizeVendor(raw: string | undefined, name = ""): PsionicGpuVendor {
  const v = raw?.trim().toLowerCase() ?? "";
  if (v === "apple" || v === "0x106b") return "apple";
  if (v === "nvidia" || v === "0x10de") return "nvidia";
  if (v === "amd" || v === "0x1002" || v === "0x1022") return "amd";
  if (v === "intel" || v === "0x8086") return "intel";
  const lowerName = name.toLowerCase();
  if (lowerName.includes("apple")) return "apple";
  if (
    lowerName.includes("nvidia") ||
    lowerName.includes("geforce") ||
    lowerName.includes("rtx") ||
    lowerName.includes("tesla") ||
    lowerName.includes("quadro") ||
    /\b(gb10|gb200|gh200|h100|h200|a100|b200)\b/.test(lowerName)
  ) {
    return "nvidia";
  }
  if (lowerName.includes("amd") || lowerName.includes("radeon") || lowerName.includes("ryzen")) {
    return "amd";
  }
  if (lowerName.includes("intel") || lowerName.includes("arc") || lowerName.includes("iris")) {
    return "intel";
  }
  return "unknown";
}

function normalizeMemoryType(raw: string | undefined): PsionicGpuMemoryType | undefined {
  const v = raw?.trim().toLowerCase();
  if (v === "discrete") return "discrete";
  if (v === "unified") return "unified";
  if (v === "none") return "none";
  return undefined;
}

export function parseNvidiaDriverMajor(driverVersion: string | null | undefined): number | null {
  if (typeof driverVersion !== "string") return null;
  const trimmed = driverVersion.trim();
  if (!trimmed || /^\[?n\/a\]?$/i.test(trimmed)) return null;
  const match = /^(\d+)/.exec(trimmed);
  if (!match) return null;
  const major = Number.parseInt(match[1]!, 10);
  return Number.isInteger(major) && major > 0 ? major : null;
}

export function checkNvidiaDriverFloor(input: {
  readonly driverVersion: string | null | undefined;
  readonly smMajor: number;
  readonly platform?: NodeJS.Platform | undefined;
}): {
  readonly ok: boolean;
  readonly minDriverMajor: number;
  readonly detectedMajor: number | null;
  readonly diagnosticCode: PsionicDiagnosticCode;
} {
  const minDriverMajor = input.smMajor >= 12 ? 570 : 535;
  const detectedMajor = parseNvidiaDriverMajor(input.driverVersion);
  if (detectedMajor === null) {
    return {
      ok: true,
      minDriverMajor,
      detectedMajor: null,
      diagnosticCode: null,
    };
  }
  const ok = detectedMajor >= minDriverMajor;
  return {
    ok,
    minDriverMajor,
    detectedMajor,
    diagnosticCode: ok
      ? null
      : input.platform === "win32"
        ? "windows_driver_update_required"
        : "driver_too_old",
  };
}

export function isVramContended(vramTotalMB: number, vramUsedByOthersMB: number): boolean {
  if (vramTotalMB <= 0 || vramUsedByOthersMB <= 0) return false;
  return vramUsedByOthersMB > Math.max(4096, Math.round(vramTotalMB * 0.1));
}

function parseSmiNumberMB(raw: string): number {
  const cleaned = raw.trim();
  if (!cleaned || /^\[?(?:n\/a|not supported)\]?$/i.test(cleaned)) {
    return 0;
  }
  const val = Number(cleaned);
  return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
}

export function parseNvidiaSmiCsv(stdout: string): ParsedNvidiaSmiResult {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const devices: PsionicRawGpuDeviceInput[] = [];
  let detectedDriver: string | null = null;

  for (const line of lines) {
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 6) continue;
    const indexStr = parts[0]!;
    if (!/^\d+$/.test(indexStr)) continue;
    const index = Number.parseInt(indexStr, 10);

    const driverRaw = parts[parts.length - 1]!;
    const computeCapRaw = parts[parts.length - 2]!;
    const memFreeRaw = parts[parts.length - 3]!;
    const memTotalRaw = parts[parts.length - 4]!;
    const nameRaw = parts.slice(1, parts.length - 4).join(", ").trim();

    const vramTotalMB = parseSmiNumberMB(memTotalRaw);
    const vramFreeMB = parseSmiNumberMB(memFreeRaw);

    let smMajor = 0;
    let smMinor = 0;
    const ccMatch = /^(\d+)\.(\d+)$/.exec(computeCapRaw);
    if (ccMatch) {
      smMajor = Number.parseInt(ccMatch[1]!, 10) || 0;
      smMinor = Number.parseInt(ccMatch[2]!, 10) || 0;
    }

    const driverVersion =
      driverRaw && !/^\[?(?:n\/a|not supported)\]?$/i.test(driverRaw) ? driverRaw : null;
    if (driverVersion && !detectedDriver) {
      detectedDriver = driverVersion;
    }

    const isPlaceholderName = !nameRaw || /^\[?(?:n\/a|unknown)\]?$/i.test(nameRaw);
    const inferredVendor: PsionicGpuVendor = isPlaceholderName
      ? vramTotalMB > 0 || smMajor > 0
        ? "nvidia"
        : "unknown"
      : normalizeVendor(undefined, nameRaw) === "unknown"
        ? "nvidia"
        : normalizeVendor(undefined, nameRaw);

    devices.push({
      index,
      vendor: inferredVendor,
      name: isPlaceholderName ? "N/A" : nameRaw,
      vramTotalMB,
      vramFreeMB,
      smMajor,
      smMinor,
      driverVersion,
      interconnectRank: smMajor >= 12 ? 90 : smMajor >= 9 ? 85 : 80,
    });
  }

  return {
    driverVersion: detectedDriver,
    devices,
  };
}

function readSysfsText(
  filePath: string,
  readFileSyncFn: (p: string) => Buffer | string,
): string | null {
  try {
    const raw = readFileSyncFn(filePath);
    const str = typeof raw === "string" ? raw : raw.toString("utf8");
    const trimmed = str.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function readSysfsBytesMB(
  filePath: string,
  readFileSyncFn: (p: string) => Buffer | string,
): number {
  const txt = readSysfsText(filePath, readFileSyncFn);
  if (!txt) return 0;
  const n = Number(txt);
  return Number.isFinite(n) && n > 0 ? Math.round(n / MIB) : 0;
}

function readGpuMetricsFormatRevision(
  filePath: string,
  readFileSyncFn: (p: string) => Buffer | string,
): number {
  try {
    const raw = readFileSyncFn(filePath);
    const buf = typeof raw === "string" ? Buffer.from(raw, "binary") : raw;
    if (buf.length >= 4) {
      return buf.readUInt8(2);
    }
    return 0;
  } catch {
    return 0;
  }
}

const AMD_STRIX_HALO_PCI_IDS = new Set(["0x1586", "0x150e"]);

function inferSysfsGpuName(
  vendor: PsionicGpuVendor,
  pciDeviceId: string | undefined,
  explicitLabel: string | null,
  isStrixHalo: boolean,
  isIntelArc: boolean,
): string {
  if (explicitLabel && explicitLabel.length > 0) {
    return explicitLabel;
  }
  const suffix = pciDeviceId ? ` (${pciDeviceId})` : "";
  if (vendor === "amd") {
    return isStrixHalo ? `AMD Radeon Unified APU${suffix}` : `AMD Radeon GPU${suffix}`;
  }
  if (vendor === "intel") {
    return isIntelArc ? `Intel Arc GPU${suffix}` : `Intel Integrated Graphics${suffix}`;
  }
  if (vendor === "nvidia") {
    return `NVIDIA GPU${suffix}`;
  }
  return `GPU${suffix}`;
}

export function probeLinuxSysfsGpus(opts: {
  readonly drmRootPath?: string | undefined;
  readonly readdirSyncFn?: ((p: string) => string[]) | undefined;
  readonly readFileSyncFn?: ((p: string) => Buffer | string) | undefined;
} = {}): ReadonlyArray<PsionicRawGpuDeviceInput> {
  const drmRoot = opts.drmRootPath ?? "/sys/class/drm";
  const readdir = opts.readdirSyncFn ?? ((p: string) => fs.readdirSync(p));
  const readFile = opts.readFileSyncFn ?? ((p: string) => fs.readFileSync(p));

  let entries: string[];
  try {
    entries = readdir(drmRoot);
  } catch {
    return [];
  }

  const cardDirs = entries
    .filter((entry) => /^card\d+$/.test(entry))
    .sort((a, b) => Number.parseInt(a.slice(4), 10) - Number.parseInt(b.slice(4), 10));

  const out: PsionicRawGpuDeviceInput[] = [];
  for (const card of cardDirs) {
    const cardIdx = Number.parseInt(card.slice(4), 10);
    const devDir = path.join(drmRoot, card, "device");
    const vendorHex = readSysfsText(path.join(devDir, "vendor"), readFile)?.toLowerCase();
    if (!vendorHex) continue;
    const pciDeviceId = readSysfsText(path.join(devDir, "device"), readFile)?.toLowerCase() ?? undefined;
    const vendor = normalizeVendor(vendorHex);
    if (vendor === "unknown") continue;

    const vramTotalMB = readSysfsBytesMB(path.join(devDir, "mem_info_vram_total"), readFile);
    const vramUsedMB = readSysfsBytesMB(path.join(devDir, "mem_info_vram_used"), readFile);
    const gttTotalMB = readSysfsBytesMB(path.join(devDir, "mem_info_gtt_total"), readFile);
    const gttUsedMB = readSysfsBytesMB(path.join(devDir, "mem_info_gtt_used"), readFile);
    const lmemTotalMB =
      readSysfsBytesMB(path.join(devDir, "lmem_total_bytes"), readFile) ||
      readSysfsBytesMB(path.join(devDir, "tile0", "lmem_total_bytes"), readFile) ||
      readSysfsBytesMB(path.join(devDir, "gt", "gt0", "lmem_total_bytes"), readFile);
    const gpuMetricsFormatRev = readGpuMetricsFormatRevision(
      path.join(devDir, "gpu_metrics"),
      readFile,
    );
    const explicitName =
      readSysfsText(path.join(devDir, "product_name"), readFile) ??
      readSysfsText(path.join(devDir, "label"), readFile);
    const cuText = readSysfsText(path.join(devDir, "compute_units"), readFile);
    const computeUnits = cuText && /^\d+$/.test(cuText) ? Number.parseInt(cuText, 10) : undefined;

    const isStrixHalo =
      vendor === "amd" &&
      (Boolean(pciDeviceId && AMD_STRIX_HALO_PCI_IDS.has(pciLowerOrEmpty(pciDeviceId))) ||
        gpuMetricsFormatRev === 2 ||
        gpuMetricsFormatRev === 3 ||
        (gttTotalMB >= 32 * 1024 && vramTotalMB < 4 * 1024));
    const isIntelArc = vendor === "intel" && lmemTotalMB >= 2048;

    const name = inferSysfsGpuName(vendor, pciDeviceId, explicitName, isStrixHalo, isIntelArc);
    const vramFreeMB = vramTotalMB > 0 ? Math.max(0, vramTotalMB - vramUsedMB) : 0;
    const gttFreeMB = gttTotalMB > 0 ? Math.max(0, gttTotalMB - gttUsedMB) : 0;

    out.push({
      index: cardIdx,
      vendor,
      name,
      ...(pciDeviceId ? { pciDeviceId } : {}),
      vramTotalMB,
      vramFreeMB,
      ...(vramUsedMB > 0 ? { vramUsedByOthersMB: vramUsedMB } : {}),
      ...(gttTotalMB > 0 ? { gttTotalMB } : {}),
      ...(gttFreeMB > 0 ? { gttFreeMB } : {}),
      ...(lmemTotalMB > 0 ? { lmemTotalMB } : {}),
      ...(gpuMetricsFormatRev > 0 ? { gpuMetricsFormatRev } : {}),
      ...(computeUnits !== undefined ? { computeUnits } : {}),
    });
  }

  return out;
}

function pciLowerOrEmpty(val: string | undefined): string {
  return val?.toLowerCase() ?? "";
}

export function normalizeGpuDevices(input: {
  readonly rawDevices: ReadonlyArray<PsionicRawGpuDeviceInput>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly systemRamMB: number;
  readonly driverVersion?: string | null | undefined;
}): ReadonlyArray<PsionicGpuDevice> {
  if (input.rawDevices.length === 0) {
    return [];
  }

  const nvidiaPositiveCount = input.rawDevices.filter((d) => {
    const v = normalizeVendor(d.vendor, d.name);
    return v === "nvidia" && (d.vramTotalMB ?? 0) > 0;
  }).length;
  const anyPositiveDedicatedOrUnified = input.rawDevices.some(
    (d) => (d.vramTotalMB ?? 0) > 0 || (d.lmemTotalMB ?? 0) > 0 || (d.gttTotalMB ?? 0) >= 32 * 1024,
  );
  const nvidiaCandidates = input.rawDevices.filter((d) => {
    const v = normalizeVendor(d.vendor, d.name);
    return v === "nvidia";
  });

  interface IntermediateDevice {
    raw: PsionicRawGpuDeviceInput;
    vendor: PsionicGpuVendor;
    name: string;
    memoryType: PsionicGpuMemoryType;
    dedicatedVramMB: number;
    vramTotalMB: number;
    vramFreeMB: number;
    vramUsedByOthersMB: number;
    isApuCandidate: boolean;
    isIntelArc: boolean;
  }

  const staged: IntermediateDevice[] = input.rawDevices.map((raw) => {
    const name = (raw.name ?? "").trim() || "Unknown GPU";
    const vendor = normalizeVendor(raw.vendor, name);
    const explicitMemType = normalizeMemoryType(raw.memoryType);
    const rawVramMB = Math.max(0, Math.round(raw.vramTotalMB ?? 0));
    const rawFreeMB = Math.max(0, Math.round(raw.vramFreeMB ?? 0));
    const gttTotalMB = Math.max(0, Math.round(raw.gttTotalMB ?? 0));
    const gttFreeMB = Math.max(0, Math.round(raw.gttFreeMB ?? 0));
    const lmemTotalMB = Math.max(0, Math.round(raw.lmemTotalMB ?? 0));
    const metricsRev = raw.gpuMetricsFormatRev ?? 0;

    if (vendor === "apple") {
      const total = rawVramMB > 0 ? rawVramMB : input.systemRamMB;
      const free = rawFreeMB > 0 ? rawFreeMB : Math.round(total * 0.75);
      return {
        raw,
        vendor,
        name,
        memoryType: "unified",
        dedicatedVramMB: 0,
        vramTotalMB: total,
        vramFreeMB: free,
        vramUsedByOthersMB: Math.max(0, Math.round(raw.vramUsedByOthersMB ?? 0)),
        isApuCandidate: false,
        isIntelArc: false,
      };
    }

    const isArm64UnifiedNvidia =
      vendor === "nvidia" &&
      input.arch === "arm64" &&
      input.systemRamMB > 0 &&
      (explicitMemType === "unified" ||
        (rawVramMB <= 0 &&
          nvidiaPositiveCount === 0 &&
          nvidiaCandidates.length === 1 &&
          (!anyPositiveDedicatedOrUnified ||
            /\b(gb10|gb200|gh200|grace|tegra|orin|thor|jetson)\b/i.test(name))));

    if (isArm64UnifiedNvidia) {
      const total = input.systemRamMB;
      const free = rawFreeMB > 0 ? rawFreeMB : Math.round(input.systemRamMB * 0.75);
      const used = Math.max(0, Math.round(raw.vramUsedByOthersMB ?? 0));
      return {
        raw,
        vendor,
        name,
        memoryType: "unified",
        dedicatedVramMB: 0,
        vramTotalMB: total,
        vramFreeMB: free,
        vramUsedByOthersMB: used,
        isApuCandidate: false,
        isIntelArc: false,
      };
    }

    if (vendor === "intel") {
      const effectiveDiscreteMB = lmemTotalMB > 0 ? lmemTotalMB : rawVramMB;
      const isArc =
        explicitMemType === "discrete" ||
        lmemTotalMB >= 2048 ||
        (/\barc\b/i.test(name) && effectiveDiscreteMB >= 2048);
      if (isArc) {
        const free = rawFreeMB > 0 ? rawFreeMB : Math.round(effectiveDiscreteMB * 0.92);
        const used =
          raw.vramUsedByOthersMB !== undefined
            ? Math.max(0, Math.round(raw.vramUsedByOthersMB))
            : Math.max(0, effectiveDiscreteMB - free);
        return {
          raw,
          vendor,
          name,
          memoryType: "discrete",
          dedicatedVramMB: effectiveDiscreteMB,
          vramTotalMB: effectiveDiscreteMB,
          vramFreeMB: free,
          vramUsedByOthersMB: used,
          isApuCandidate: false,
          isIntelArc: true,
        };
      }
      return {
        raw,
        vendor,
        name,
        memoryType: explicitMemType ?? "unified",
        dedicatedVramMB: 0,
        vramTotalMB: effectiveDiscreteMB,
        vramFreeMB: rawFreeMB,
        vramUsedByOthersMB: 0,
        isApuCandidate: true,
        isIntelArc: false,
      };
    }

    if (vendor === "amd") {
      const pciLower = raw.pciDeviceId?.toLowerCase();
      const namedApu = /\b(strix\s*halo|radeon\s*80[56]0s|ryzen\s*ai\s*max|radeon\s*graphics|raphael|granite\s*ridge)\b/i.test(
        name,
      );
      const isApu =
        explicitMemType === "unified" ||
        Boolean(pciLower && AMD_STRIX_HALO_PCI_IDS.has(pciLower)) ||
        metricsRev === 2 ||
        metricsRev === 3 ||
        (rawVramMB < 4096 && (gttTotalMB > 0 || namedApu || (raw.computeUnits ?? 99) <= 16));

      if (isApu) {
        const unifiedPoolMB =
          gttTotalMB > 0
            ? Math.min(
                input.systemRamMB > 0 ? input.systemRamMB : gttTotalMB + rawVramMB,
                Math.max(gttTotalMB, rawVramMB),
              )
            : rawVramMB > 0
              ? rawVramMB
              : Math.round(input.systemRamMB * 0.75);
        const unifiedFreeMB =
          gttFreeMB > 0
            ? gttFreeMB
            : rawFreeMB > 0
              ? rawFreeMB
              : Math.round(unifiedPoolMB * 0.85);
        return {
          raw,
          vendor,
          name,
          memoryType: "unified",
          dedicatedVramMB: rawVramMB,
          vramTotalMB: unifiedPoolMB,
          vramFreeMB: unifiedFreeMB,
          vramUsedByOthersMB: Math.max(0, Math.round(raw.vramUsedByOthersMB ?? 0)),
          isApuCandidate: true,
          isIntelArc: false,
        };
      }

      const free = rawFreeMB > 0 ? rawFreeMB : Math.round(rawVramMB * 0.92);
      const used =
        raw.vramUsedByOthersMB !== undefined
          ? Math.max(0, Math.round(raw.vramUsedByOthersMB))
          : Math.max(0, rawVramMB - free);
      return {
        raw,
        vendor,
        name,
        memoryType: rawVramMB > 0 ? "discrete" : "none",
        dedicatedVramMB: rawVramMB,
        vramTotalMB: rawVramMB,
        vramFreeMB: free,
        vramUsedByOthersMB: used,
        isApuCandidate: false,
        isIntelArc: false,
      };
    }

    const memType: PsionicGpuMemoryType =
      explicitMemType ?? (rawVramMB > 0 ? "discrete" : "none");
    const used =
      raw.vramUsedByOthersMB !== undefined
        ? Math.max(0, Math.round(raw.vramUsedByOthersMB))
        : rawVramMB > 0
          ? Math.max(0, rawVramMB - rawFreeMB)
          : 0;
    return {
      raw,
      vendor,
      name,
      memoryType: memType,
      dedicatedVramMB: rawVramMB,
      vramTotalMB: rawVramMB,
      vramFreeMB: rawFreeMB,
      vramUsedByOthersMB: used,
      isApuCandidate: false,
      isIntelArc: false,
    };
  });

  const hasPositiveVramGpu = staged.some((d) => d.vramTotalMB > 0);
  const filtered = hasPositiveVramGpu ? staged.filter((d) => d.vramTotalMB > 0) : staged;

  const hasDiscreteGpu = filtered.some(
    (d) => d.memoryType === "discrete" && d.dedicatedVramMB >= 4096 && d.raw.integratedIgpu !== true,
  );

  return filtered.map((item, idx): PsionicGpuDevice => {
    const raw = item.raw;
    const smMajor = Math.max(0, Math.round(raw.smMajor ?? 0));
    const smMinor = Math.max(0, Math.round(raw.smMinor ?? 0));
    const appleFamily = Math.max(0, Math.round(raw.appleFamily ?? 0));
    const smallCuIgpu = raw.computeUnits !== undefined && raw.computeUnits > 0 && raw.computeUnits <= 4;

    const integratedIgpu =
      raw.integratedIgpu === true ||
      (item.vendor === "intel" && !item.isIntelArc) ||
      (hasDiscreteGpu && (item.isApuCandidate || item.dedicatedVramMB < 4096)) ||
      (item.vendor === "amd" && smallCuIgpu && (raw.gttTotalMB ?? 0) < 32 * 1024);

    let diagnosticCode: PsionicDiagnosticCode = null;
    let supportedByEngine = false;

    if (item.vendor === "apple") {
      supportedByEngine = input.platform === "darwin" && input.arch === "arm64";
    } else if (item.vendor === "nvidia") {
      const devDriver = raw.driverVersion !== undefined ? raw.driverVersion : input.driverVersion;
      const floor = checkNvidiaDriverFloor({
        driverVersion: devDriver,
        smMajor,
        platform: input.platform,
      });
      diagnosticCode = floor.diagnosticCode;
      supportedByEngine = floor.ok && !integratedIgpu;
    } else if (item.vendor === "amd") {
      supportedByEngine = false;
      if (!integratedIgpu) {
        const isStandaloneUnifiedApu =
          item.memoryType === "unified" &&
          ((raw.gttTotalMB ?? 0) >= 32 * 1024 ||
            raw.gpuMetricsFormatRev === 2 ||
            raw.gpuMetricsFormatRev === 3 ||
            item.vramTotalMB >= 32 * 1024);
        diagnosticCode = isStandaloneUnifiedApu
          ? "amd_unified_apu_detected"
          : "amd_discrete_detected";
      }
    } else if (item.vendor === "intel") {
      supportedByEngine = false;
      if (!integratedIgpu && item.isIntelArc) {
        diagnosticCode = "intel_arc_detected";
      }
    }

    const contentionWarning =
      item.memoryType === "discrete" &&
      isVramContended(item.vramTotalMB, item.vramUsedByOthersMB);

    const defaultRank = integratedIgpu
      ? 0
      : item.vendor === "apple"
        ? 100
        : item.vendor === "nvidia"
          ? item.memoryType === "unified"
            ? 95
            : 80 + Math.min(15, smMajor)
          : 20;

    return {
      index: typeof raw.index === "number" && Number.isInteger(raw.index) ? raw.index : idx,
      vendor: item.vendor,
      name: item.name,
      ...(raw.pciDeviceId ? { pciDeviceId: raw.pciDeviceId } : {}),
      memoryType: item.memoryType,
      vramTotalMB: item.vramTotalMB,
      vramFreeMB: item.vramFreeMB,
      vramUsedByOthersMB: item.vramUsedByOthersMB,
      contentionWarning,
      smMajor,
      smMinor,
      appleFamily,
      integratedIgpu,
      interconnectRank:
        typeof raw.interconnectRank === "number" && Number.isFinite(raw.interconnectRank)
          ? raw.interconnectRank
          : defaultRank,
      supportedByEngine,
      diagnosticCode,
    };
  });
}

export function selectPrimaryGpuDevice(
  devices: ReadonlyArray<PsionicGpuDevice>,
): PsionicGpuDevice | null {
  if (devices.length === 0) return null;
  const nonIgpu = devices.filter((d) => !d.integratedIgpu);
  const pool = nonIgpu.length > 0 ? nonIgpu : devices;

  const sorted = [...pool].sort((a, b) => {
    const aEngineVendor = a.vendor === "apple" || a.vendor === "nvidia" ? 1 : 0;
    const bEngineVendor = b.vendor === "apple" || b.vendor === "nvidia" ? 1 : 0;
    if (aEngineVendor !== bEngineVendor) return bEngineVendor - aEngineVendor;
    if (a.supportedByEngine !== b.supportedByEngine) {
      return a.supportedByEngine ? -1 : 1;
    }
    if (a.vramTotalMB !== b.vramTotalMB) return b.vramTotalMB - a.vramTotalMB;
    if (a.vramFreeMB !== b.vramFreeMB) return b.vramFreeMB - a.vramFreeMB;
    if (a.interconnectRank !== b.interconnectRank) return b.interconnectRank - a.interconnectRank;
    return a.index - b.index;
  });

  return sorted[0] ?? null;
}
