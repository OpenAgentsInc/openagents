// Firm reason: 6 (Electron desktop main-process Psionic Qwen4-35B-A3B server CLI builder, GGUF NextN MTP header detector, and startup error formatter #14485)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  admitSurgicalAdapter,
  type SurgeryAdapterManifest,
  type SurgeryAdmissionPolicy,
  type SurgeryAdmissionReasonCode,
  type SurgeryScorecardDisplaySummary,
} from "@openagentsinc/shared/behavioral-surgery.ts";

const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian
const GGUF_HEADER_SCAN_BYTES = 65_536;

/**
 * GGUF v2/v3 scalar byte widths by metadata value type ID.
 * Types 8 (STRING) and 9 (ARRAY) are variable-length and handled explicitly.
 */
const GGUF_FIXED_VALUE_BYTES: Readonly<Record<number, number>> = {
  0: 1, // UINT8
  1: 1, // INT8
  2: 2, // UINT16
  3: 2, // INT16
  4: 4, // UINT32
  5: 4, // INT32
  6: 4, // FLOAT32
  7: 1, // BOOL
  10: 8, // UINT64
  11: 8, // INT64
  12: 8, // FLOAT64
};

function readSafeUint64Number(buf: Buffer, offset: number): number | null {
  if (offset + 8 > buf.length) return null;
  const val = buf.readBigUInt64LE(offset);
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(val);
}

function readGgufScalarInt(buf: Buffer, offset: number, valueType: number): { value: number; nextOffset: number } | null {
  switch (valueType) {
    case 0:
      return offset + 1 <= buf.length ? { value: buf.readUInt8(offset), nextOffset: offset + 1 } : null;
    case 1:
      return offset + 1 <= buf.length ? { value: buf.readInt8(offset), nextOffset: offset + 1 } : null;
    case 2:
      return offset + 2 <= buf.length ? { value: buf.readUInt16LE(offset), nextOffset: offset + 2 } : null;
    case 3:
      return offset + 2 <= buf.length ? { value: buf.readInt16LE(offset), nextOffset: offset + 2 } : null;
    case 4:
      return offset + 4 <= buf.length ? { value: buf.readUInt32LE(offset), nextOffset: offset + 4 } : null;
    case 5:
      return offset + 4 <= buf.length ? { value: buf.readInt32LE(offset), nextOffset: offset + 4 } : null;
    case 10: {
      if (offset + 8 > buf.length) return null;
      return { value: Number(buf.readBigUInt64LE(offset)), nextOffset: offset + 8 };
    }
    case 11: {
      if (offset + 8 > buf.length) return null;
      return { value: Number(buf.readBigInt64LE(offset)), nextOffset: offset + 8 };
    }
    default:
      return null;
  }
}

function skipGgufValue(buf: Buffer, offset: number, valueType: number, depth = 0): number | null {
  if (depth > 4) return null;
  const fixed = GGUF_FIXED_VALUE_BYTES[valueType];
  if (fixed !== undefined) {
    return offset + fixed <= buf.length ? offset + fixed : null;
  }
  if (valueType === 8) {
    const strLen = readSafeUint64Number(buf, offset);
    if (strLen === null || offset + 8 + strLen > buf.length) return null;
    return offset + 8 + strLen;
  }
  if (valueType === 9) {
    if (offset + 12 > buf.length) return null;
    const elemType = buf.readUInt32LE(offset);
    const count = readSafeUint64Number(buf, offset + 4);
    if (count === null) return null;
    let cur = offset + 12;
    const elemFixed = GGUF_FIXED_VALUE_BYTES[elemType];
    if (elemFixed !== undefined) {
      const total = count * elemFixed;
      return cur + total <= buf.length ? cur + total : null;
    }
    for (let i = 0; i < count; i += 1) {
      const next = skipGgufValue(buf, cur, elemType, depth + 1);
      if (next === null) return null;
      cur = next;
    }
    return cur;
  }
  return null;
}

/**
 * Inspects the first 64 KiB of a GGUF v2/v3 shard header to detect whether the
 * checkpoint already embeds a NextN MTP prediction block (`*.nextn_predict_layers > 0`
 * or `*.n_layer_nextn > 0`), matching `qwen4_gguf_attach_mtp` in `vendor/psionic`.
 *
 * Avoids passing a redundant `--mtp` companion file that causes `psionic-qwen4-serve`
 * to map ~22 GB of GGUF + PLE weights, fail with `model already has a NextN MTP block`,
 * and reload all weights a second time on cold startup.
 */
export function doesGgufHeaderBufferEmbedNextNMtp(buf: Buffer): boolean {
  if (buf.length < 24) return false;
  if (buf.readUInt32LE(0) !== GGUF_MAGIC) return false;
  const version = buf.readUInt32LE(4);
  if (version !== 2 && version !== 3) return false;

  const kvCount = readSafeUint64Number(buf, 16);
  if (kvCount === null || kvCount <= 0) return false;

  let offset = 24;
  const maxEntries = Math.min(kvCount, 512);
  for (let i = 0; i < maxEntries; i += 1) {
    const keyLen = readSafeUint64Number(buf, offset);
    if (keyLen === null || keyLen <= 0 || keyLen > 1024 || offset + 8 + keyLen + 4 > buf.length) {
      return false;
    }
    const keyStart = offset + 8;
    const key = buf.toString("utf8", keyStart, keyStart + keyLen);
    const valueTypeOffset = keyStart + keyLen;
    const valueType = buf.readUInt32LE(valueTypeOffset);
    const valueOffset = valueTypeOffset + 4;

    if (key.endsWith(".nextn_predict_layers") || key.endsWith(".n_layer_nextn")) {
      const parsed = readGgufScalarInt(buf, valueOffset, valueType);
      return parsed !== null && parsed.value > 0;
    }

    const nextOffset = skipGgufValue(buf, valueOffset, valueType);
    if (nextOffset === null) return false;
    offset = nextOffset;
  }

  return false;
}

export function doesGgufEmbedNextNMtpBlock(modelPath: string | null | undefined): boolean {
  if (!modelPath) return false;
  let fd: number | null = null;
  try {
    fd = fs.openSync(modelPath, "r");
    const buf = Buffer.allocUnsafe(GGUF_HEADER_SCAN_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, GGUF_HEADER_SCAN_BYTES, 0);
    if (bytesRead < 24) return false;
    return doesGgufHeaderBufferEmbedNextNMtp(buf.subarray(0, bytesRead));
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export interface BuildQwen4ServerSpawnArgsOptions {
  readonly modelPath: string;
  readonly kernelsPath: string;
  readonly port: number;
  readonly ctxSize: number;
  readonly mtpEnabled: boolean;
  readonly useMtpCompanion: boolean;
  readonly mtpPath: string | null;
  readonly useMmproj: boolean;
  readonly mmprojPath: string | null;
  readonly draftK?: number | undefined;
  readonly maxSlots?: number | undefined;
  readonly prefixSlots?: number | undefined;
  readonly chatTemplateFile?: string | null | undefined;
  readonly loraPath?: string | null | undefined;
  /** Verified `behavioral-surgery-v1` attention-only `--lora` path (takes precedence over raw `loraPath`). */
  readonly surgicalLoraPath?: string | null | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

export interface Qwen4SurgicalLoraVerificationInput {
  readonly adapterPath: string;
  readonly manifest: SurgeryAdapterManifest;
  readonly baseModelSha256: string;
  /** Optional precomputed adapter file SHA-256; computed directly from `adapterPath` when omitted. */
  readonly observedAdapterSha256?: string | null | undefined;
  readonly policy?: Partial<SurgeryAdmissionPolicy> | undefined;
}

export type Qwen4SurgicalLoraVerificationResult =
  | {
      readonly ok: true;
      readonly loraPath: string;
      readonly baseModelSha256: string;
      readonly adapterSha256: string;
      readonly scorecardSummary: SurgeryScorecardDisplaySummary;
    }
  | {
      readonly ok: false;
      readonly loraPath: null;
      readonly reasons: ReadonlyArray<SurgeryAdmissionReasonCode | "missing_adapter_file">;
      readonly details: ReadonlyArray<string>;
      readonly error: string;
    };

export function computeFileSha256HexSync(filePath: string): string | null {
  let fd: number | null = null;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0) return null;
    fd = fs.openSync(filePath, "r");
    const hash = crypto.createHash("sha256");
    const chunk = Buffer.allocUnsafe(65_536);
    while (true) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      hash.update(chunk.subarray(0, read));
    }
    return hash.digest("hex");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/**
 * Verifies a local `behavioral-surgery-v1` adapter artifact on disk against its
 * signed `SurgeryAdapterManifest` (`(base_model_sha256, adapter_sha256)` + Gate 1–6
 * NIP-EVAL scorecard floor) fail-closed before passing `--lora` to `psionic-qwen4-serve`.
 */
export function verifyQwen4SurgicalLora(
  input: Qwen4SurgicalLoraVerificationInput,
): Qwen4SurgicalLoraVerificationResult {
  const adapterPath = input.adapterPath.trim();
  const observedSha =
    input.observedAdapterSha256 !== undefined
      ? input.observedAdapterSha256
      : computeFileSha256HexSync(adapterPath);
  if (observedSha === null) {
    const detail = `Surgical LoRA adapter file is missing or unreadable: ${adapterPath}`;
    return {
      ok: false,
      loraPath: null,
      reasons: ["missing_adapter_file"],
      details: [detail],
      error: detail,
    };
  }
  const decision = admitSurgicalAdapter({
    manifest: input.manifest,
    expectedBaseModelSha256: input.baseModelSha256,
    observedAdapterSha256: observedSha,
    policy: input.policy,
  });
  if (!decision.admitted) {
    return {
      ok: false,
      loraPath: null,
      reasons: decision.reasons,
      details: decision.details,
      error: `Refused surgical LoRA (${decision.reasons.join(", ")}): ${decision.details[0] ?? "admission failed"}`,
    };
  }
  return {
    ok: true,
    loraPath: adapterPath,
    baseModelSha256: decision.baseModelSha256,
    adapterSha256: decision.adapterSha256,
    scorecardSummary: decision.scorecardSummary,
  };
}

export interface Qwen4ServerSpawnArgsResult {
  readonly serverArgs: string[];
  readonly maxSlots: number;
  readonly prefixSlots: number;
  readonly autoPrefixCache: boolean;
}

function parseBoundedEnvInt(
  raw: string | undefined,
  min: number,
  max: number,
): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * Builds deterministic CLI arguments for Desktop-managed `psionic-qwen4-serve`.
 *
 * Defaults `maxSlots` to `1` (`--max-slots 1`), `prefixSlots` to `4` (`--prefix-slots 4`),
 * and enables `--auto-prefix-cache` so Desktop requests route through the single-slot
 * KV-prefix-cached + MTP/DFlash2 + native `qwen4_think_budget` execution path instead of
 * the uncached `batch_slots=4` scheduler (#14485).
 */
export function buildQwen4LocalServerSpawnArgs(
  opts: BuildQwen4ServerSpawnArgsOptions,
): Qwen4ServerSpawnArgsResult {
  const env = opts.env ?? {};

  const maxSlots =
    (typeof opts.maxSlots === "number" && Number.isFinite(opts.maxSlots)
      ? Math.min(8, Math.max(1, Math.round(opts.maxSlots)))
      : undefined) ??
    parseBoundedEnvInt(env["OA_PSIONIC_QWEN4_MAX_SLOTS"], 1, 8) ??
    parseBoundedEnvInt(env["PSIONIC_MAX_SLOTS"], 1, 8) ??
    1;

  const prefixSlots =
    (typeof opts.prefixSlots === "number" && Number.isFinite(opts.prefixSlots)
      ? Math.min(16, Math.max(1, Math.round(opts.prefixSlots)))
      : undefined) ??
    parseBoundedEnvInt(env["OA_PSIONIC_QWEN4_PREFIX_SLOTS"], 1, 16) ??
    4;

  const autoPrefixRaw = env["OA_PSIONIC_QWEN4_AUTO_PREFIX_CACHE"]?.trim().toLowerCase();
  const autoPrefixCache = autoPrefixRaw !== "0" && autoPrefixRaw !== "false";

  const rawDraftK =
    opts.draftK ??
    (env["OA_PSIONIC_QWEN4_DRAFT_K"]?.trim()
      ? Number.parseInt(env["OA_PSIONIC_QWEN4_DRAFT_K"]!.trim(), 10)
      : undefined);
  const explicitDraftK =
    typeof rawDraftK === "number" && Number.isFinite(rawDraftK) && rawDraftK >= 0
      ? Math.min(4, Math.max(0, Math.round(rawDraftK)))
      : undefined;

  const serverArgs: string[] = [
    "--model",
    opts.modelPath,
    "--kernels",
    opts.kernelsPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(opts.port),
    "--ctx-size",
    String(opts.ctxSize),
    "--max-slots",
    String(maxSlots),
    "--prefix-slots",
    String(prefixSlots),
  ];
  if (autoPrefixCache) {
    serverArgs.push("--auto-prefix-cache");
  }
  if (opts.useMtpCompanion && opts.mtpPath) {
    serverArgs.push("--mtp", opts.mtpPath);
  } else if (!opts.mtpEnabled) {
    serverArgs.push("--no-mtp");
  }
  if (explicitDraftK !== undefined && opts.mtpEnabled) {
    serverArgs.push("--draft-k", String(explicitDraftK));
  }
  if (opts.useMmproj && opts.mmprojPath) {
    serverArgs.push("--mmproj", opts.mmprojPath);
  }
  if (opts.chatTemplateFile) {
    serverArgs.push("--chat-template-file", opts.chatTemplateFile);
  }
  const effectiveLoraPath =
    (typeof opts.surgicalLoraPath === "string" && opts.surgicalLoraPath.trim().length > 0
      ? opts.surgicalLoraPath.trim()
      : null) ??
    (typeof opts.loraPath === "string" && opts.loraPath.trim().length > 0
      ? opts.loraPath.trim()
      : null);
  if (effectiveLoraPath) {
    serverArgs.push("--lora", effectiveLoraPath);
  }

  return {
    serverArgs,
    maxSlots,
    prefixSlots,
    autoPrefixCache,
  };
}

export function describeCompanionSkipLog(modelPath: string, mtpPath: string | null): string {
  return `${path.basename(modelPath)} already embeds a NextN MTP block; skipping companion ${path.basename(mtpPath ?? "")}`;
}
