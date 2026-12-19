// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { writeAtomicFile } from "./storeHelpers.ts";

export type QualificationProbeId = "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7" | "P8";
export type QualificationProbeStatus = "pass" | "fail" | "skipped";

export interface QualificationProbeResult {
  readonly id: QualificationProbeId;
  readonly name: string;
  readonly mandatory: boolean;
  readonly status: QualificationProbeStatus;
  readonly durationMs: number;
  readonly detail: string;
  readonly failureCode?: string | undefined;
  readonly errorExcerpt?: string | undefined;
}

export interface QualificationPerformanceMetrics {
  readonly coldTtftMs: number;
  readonly warmTtftMs: number;
  readonly prefillTokPerSec: number;
  readonly decodeTokPerSec: number;
  readonly coldPrefillTokPerSec?: number | undefined;
  readonly warmCachedTtftMs?: number | undefined;
  readonly testedCtxTokens?: number | undefined;
  readonly needleHits50Pct?: number | undefined;
  readonly needleHits85Pct?: number | undefined;
  readonly soakSlots?: number | undefined;
  readonly soakNeedleHits?: number | undefined;
  readonly soakNeedleTotal?: number | undefined;
  readonly peakGpuResidentBytes?: number | undefined;
  readonly peakHostAnonBytes?: number | undefined;
  readonly peakFootprintBytes?: number | undefined;
  readonly admittedCapBytes?: number | undefined;
}

export interface ModelQualificationCapabilities {
  readonly chatReady: boolean;
  readonly toolsVerified: boolean;
  readonly thinkingVerified: boolean;
  readonly visionVerified: boolean;
  readonly longContextVerified?: boolean | undefined;
  readonly concurrentSoakVerified?: boolean | undefined;
}

export interface ModelQualificationReceipt {
  readonly profileKey: string;
  readonly weightsSha256: string;
  readonly loraSha256: string | null;
  readonly engineBuild: string;
  readonly gpuId: string;
  readonly modelId: string;
  readonly qualifiedAt: number;
  readonly durationMs: number;
  readonly passed: boolean;
  readonly mandatoryPassed: boolean;
  readonly capabilities: ModelQualificationCapabilities;
  readonly metrics: QualificationPerformanceMetrics;
  readonly probes: ReadonlyArray<QualificationProbeResult>;
  readonly failureCode: string | null;
  readonly badgeSummary: string;
}

export interface ModelProfileKeyParts {
  readonly weightsSha256: string;
  readonly loraSha256?: string | null | undefined;
  readonly engineBuild: string;
  readonly gpuId: string;
}

export function buildModelProfileKey(parts: ModelProfileKeyParts): string {
  const weights = parts.weightsSha256.trim().toLowerCase();
  const loraRaw = parts.loraSha256?.trim().toLowerCase() ?? "";
  const lora = loraRaw.length > 0 ? loraRaw : "none";
  const engine = parts.engineBuild.trim() || "unknown";
  const gpu = parts.gpuId.trim() || "default";
  return `${weights}:${lora}:${engine}:${gpu}`;
}

export function formatQualificationBadgeSummary(params: {
  readonly capabilities: ModelQualificationCapabilities;
  readonly decodeTokPerSec: number;
}): string {
  const parts: string[] = ["Verified"];
  if (params.capabilities.toolsVerified) {
    parts.push("Tools");
  }
  if (params.capabilities.visionVerified) {
    parts.push("Vision");
  }
  if (params.capabilities.longContextVerified) {
    parts.push("LongCtx");
  }
  if (params.capabilities.concurrentSoakVerified) {
    parts.push("Soak");
  }
  if (Number.isFinite(params.decodeTokPerSec) && params.decodeTokPerSec > 0) {
    parts.push(`${Math.round(params.decodeTokPerSec)} tok/s`);
  }
  return parts.join(" · ");
}

export function redactQualificationExcerpt(raw: string, maxLength = 240): string {
  let cleaned = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bhf_[A-Za-z0-9]{6,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]")
    .replace(/\b(token|api_key|apikey|secret|password|authorization)=([^\s&"']+)/gi, "$1=[REDACTED]")
    .replace(/[A-Za-z]:\\[^\s"':<>|]+/g, "<path>")
    .replace(
      /\/(?:Users|home|private|var|tmp|opt|Volumes|etc|root)\/[^\s"':<>|]+/g,
      "<path>",
    )
    .replace(/(?:^|[\s("'])\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){2,}/g, (m) => {
      const lead = m[0] === "/" ? "" : m[0]!;
      return `${lead}<path>`;
    })
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length > maxLength) {
    cleaned = `${cleaned.slice(0, Math.max(16, maxLength - 1))}…`;
  }
  return cleaned;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodePngChunk(typeAscii: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.byteLength);
  chunk.writeUInt32BE(data.byteLength, 0);
  chunk.write(typeAscii, 4, 4, "ascii");
  if (data.byteLength > 0) {
    Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(chunk, 8);
  }
  const crcVal = crc32(chunk.subarray(4, 8 + data.byteLength));
  chunk.writeUInt32BE(crcVal, 8 + data.byteLength);
  return chunk;
}

export function buildSyntheticRedSquarePngBytes(size = 64): Uint8Array {
  const dim = Math.max(1, Math.min(512, Math.floor(size)));
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dim, 0);
  ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + dim * 3;
  const rawScanlines = Buffer.alloc(dim * rowBytes);
  for (let y = 0; y < dim; y += 1) {
    const rowStart = y * rowBytes;
    rawScanlines[rowStart] = 0;
    for (let x = 0; x < dim; x += 1) {
      const px = rowStart + 1 + x * 3;
      rawScanlines[px] = 255;
      rawScanlines[px + 1] = 0;
      rawScanlines[px + 2] = 0;
    }
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  const out = Buffer.concat([
    signature,
    encodePngChunk("IHDR", ihdr),
    encodePngChunk("IDAT", compressed),
    encodePngChunk("IEND", new Uint8Array(0)),
  ]);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

export const SYNTHETIC_64X64_RED_PNG_BASE64: string = Buffer.from(
  buildSyntheticRedSquarePngBytes(64),
).toString("base64");
export const SYNTHETIC_64X64_RED_PNG_DATA_URL =
  `data:image/png;base64,${SYNTHETIC_64X64_RED_PNG_BASE64}`;

export interface ModelProfilesFileSchema {
  readonly schemaVersion: 1;
  readonly updatedAt: number;
  readonly profiles: Readonly<Record<string, ModelQualificationReceipt>>;
}

export interface ModelProfileStoreOptions {
  readonly homeDir?: string | undefined;
  readonly filePath?: string | undefined;
}

function sanitizeReceiptForPersistence(
  receipt: ModelQualificationReceipt,
): ModelQualificationReceipt {
  const sanitizedProbes: QualificationProbeResult[] = receipt.probes.map((p) => ({
    ...p,
    detail: redactQualificationExcerpt(p.detail),
    ...(p.errorExcerpt !== undefined
      ? { errorExcerpt: redactQualificationExcerpt(p.errorExcerpt) }
      : {}),
  }));
  return {
    ...receipt,
    probes: sanitizedProbes,
  };
}

export class ModelProfileStore {
  readonly filePath: string;

  constructor(opts?: ModelProfileStoreOptions) {
    const home = opts?.homeDir ?? os.homedir();
    this.filePath =
      opts?.filePath ?? path.join(home, ".openagents", "models", "profiles.json");
  }

  async readAll(): Promise<Readonly<Record<string, ModelQualificationReceipt>>> {
    if (!fs.existsSync(this.filePath)) {
      return {};
    }
    try {
      const raw = await fsp.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<ModelProfilesFileSchema>;
      if (
        !parsed ||
        parsed.schemaVersion !== 1 ||
        typeof parsed.profiles !== "object" ||
        parsed.profiles === null ||
        Array.isArray(parsed.profiles)
      ) {
        return {};
      }
      return parsed.profiles;
    } catch {
      return {};
    }
  }

  async get(profileKey: string): Promise<ModelQualificationReceipt | null> {
    const all = await this.readAll();
    return all[profileKey] ?? null;
  }

  async getByParts(parts: ModelProfileKeyParts): Promise<ModelQualificationReceipt | null> {
    return this.get(buildModelProfileKey(parts));
  }

  async put(receipt: ModelQualificationReceipt): Promise<ModelQualificationReceipt> {
    const sanitized = sanitizeReceiptForPersistence(receipt);
    const existing = await this.readAll();
    const nextPayload: ModelProfilesFileSchema = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      profiles: {
        ...existing,
        [sanitized.profileKey]: sanitized,
      },
    };
    await writeAtomicFile(this.filePath, `${JSON.stringify(nextPayload, null, 2)}\n`);
    return sanitized;
  }

  async delete(profileKey: string): Promise<boolean> {
    const existing = await this.readAll();
    if (!(profileKey in existing)) {
      return false;
    }
    const nextProfiles: Record<string, ModelQualificationReceipt> = {};
    for (const [k, v] of Object.entries(existing)) {
      if (k !== profileKey) {
        nextProfiles[k] = v;
      }
    }
    const nextPayload: ModelProfilesFileSchema = {
      schemaVersion: 1,
      updatedAt: Date.now(),
      profiles: nextProfiles,
    };
    await writeAtomicFile(this.filePath, `${JSON.stringify(nextPayload, null, 2)}\n`);
    return true;
  }

  async list(): Promise<ReadonlyArray<ModelQualificationReceipt>> {
    const all = await this.readAll();
    return Object.values(all);
  }
}
