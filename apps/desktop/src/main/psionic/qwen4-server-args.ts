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
  /** Optional verified `~/.openagents/cache/psionic/prefix-<sha256>.bin` path passed via `--prefix-snapshot-load` (#14645). */
  readonly prefixSnapshotLoadPath?: string | null | undefined;
  /** Optional prefix cache directory (`~/.openagents/cache/psionic`) scanned for newest valid `QW4PMMAP` `prefix-*.bin` when `prefixSnapshotLoadPath` is omitted (`OO-03`). */
  readonly prefixCacheDir?: string | null | undefined;
  /** Owner-first `LOCAL` KV reserve percentage (`psionic#1213`, default `35`, clamped `[0, 90]`). */
  readonly localKvReservePct?: number | undefined;
  /** Optional `IE-04` adaptive ITL target in ms (`--itl-target-ms`, `psionic@be1b7d06`). */
  readonly itlTargetMs?: number | undefined;
  /** Optional `IE-04` adaptive prefill minimum chunk tokens (`--prefill-chunk-min`, `psionic@be1b7d06`). */
  readonly prefillChunkMin?: number | undefined;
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

export const DEFAULT_QWEN4_LOCAL_KV_RESERVE_PCT = 35;

export interface Qwen4ServerSpawnArgsResult {
  readonly serverArgs: string[];
  readonly maxSlots: number;
  readonly prefixSlots: number;
  readonly localKvReservePct: number;
  readonly autoPrefixCache: boolean;
  readonly prefixSnapshotLoadPath: string | null;
}

export function clampQwen4LocalKvReservePct(rawPct: number | null | undefined): number {
  if (typeof rawPct !== "number" || !Number.isFinite(rawPct) || rawPct < 0) {
    return DEFAULT_QWEN4_LOCAL_KV_RESERVE_PCT;
  }
  return Math.min(90, Math.max(0, Math.round(rawPct)));
}

/**
 * Discovers the newest valid `QW4PMMAP` (`prefix-<sha256>.bin` or `prefix-latest.q4p`) `Snapshot A`
 * prewarm file inside `prefixCacheDir` (`~/.openagents/cache/psionic`) when no explicit path was set.
 */
export function discoverLatestQwen4SnapshotBinFile(
  prefixCacheDir: string | null | undefined,
): string | null {
  const cleanDir = prefixCacheDir?.trim() ?? "";
  if (!cleanDir) return null;
  try {
    if (!fs.existsSync(cleanDir)) return null;
    let bestPath: string | null = null;
    let bestMtimeMs = -1;
    for (const entry of fs.readdirSync(cleanDir)) {
      if (!/^prefix-[0-9a-f]{64}\.bin$/i.test(entry)) continue;
      const fullPath = path.join(cleanDir, entry);
      if (!isValidQwen4SnapshotBinFile(fullPath)) continue;
      try {
        const st = fs.statSync(fullPath);
        if (st.mtimeMs > bestMtimeMs) {
          bestMtimeMs = st.mtimeMs;
          bestPath = fullPath;
        }
      } catch {
        // Ignore racing cache file deletions.
      }
    }
    if (bestPath) return bestPath;
    const fallbackLatest = path.join(cleanDir, QWEN4_LATEST_Q4P_FILENAME);
    if (isValidQwen4SnapshotBinFile(fallbackLatest)) {
      return fallbackLatest;
    }
    return null;
  } catch {
    return null;
  }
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

  const localKvReservePct =
    opts.localKvReservePct !== undefined
      ? clampQwen4LocalKvReservePct(opts.localKvReservePct)
      : (parseBoundedEnvInt(env["OA_PSIONIC_QWEN4_LOCAL_KV_RESERVE_PCT"], 0, 90) ??
          parseBoundedEnvInt(env["PSIONIC_LOCAL_KV_RESERVE_PCT"], 0, 90) ??
          DEFAULT_QWEN4_LOCAL_KV_RESERVE_PCT);

  const itlTargetMs =
    (typeof opts.itlTargetMs === "number" && Number.isFinite(opts.itlTargetMs) && opts.itlTargetMs > 0
      ? Math.min(500, Math.max(5, Math.round(opts.itlTargetMs)))
      : undefined) ??
    parseBoundedEnvInt(env["OA_PSIONIC_QWEN4_ITL_TARGET_MS"], 5, 500);

  const prefillChunkMin =
    (typeof opts.prefillChunkMin === "number" &&
    Number.isFinite(opts.prefillChunkMin) &&
    opts.prefillChunkMin >= 32
      ? Math.min(4096, Math.max(32, Math.round(opts.prefillChunkMin)))
      : undefined) ??
    parseBoundedEnvInt(env["OA_PSIONIC_QWEN4_PREFILL_CHUNK_MIN"], 32, 4096);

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
    "--local-kv-reserve-percent",
    String(localKvReservePct),
  ];
  if (itlTargetMs !== undefined) {
    serverArgs.push("--itl-target-ms", String(itlTargetMs));
  }
  if (prefillChunkMin !== undefined) {
    serverArgs.push("--prefill-chunk-min", String(prefillChunkMin));
  }
  const explicitSnapshotPath =
    autoPrefixCache &&
    typeof opts.prefixSnapshotLoadPath === "string" &&
    opts.prefixSnapshotLoadPath.trim().length > 0
      ? opts.prefixSnapshotLoadPath.trim()
      : null;
  const discoveredSnapshotPath =
    autoPrefixCache && !explicitSnapshotPath
      ? discoverLatestQwen4SnapshotBinFile(
          opts.prefixCacheDir ?? env["QWEN4_PREFIX_CACHE_DIR"] ?? null,
        )
      : null;
  const cleanSnapshotLoadPath = explicitSnapshotPath ?? discoveredSnapshotPath;
  if (cleanSnapshotLoadPath) {
    // Pass `--prefix-snapshot-load` WITHOUT `--auto-prefix-cache` so `psionic-qwen4-serve`
    // mmaps `Snapshot A` in <15ms at startup and keeps `Snapshot A/B` in `--prefix-slots` RAM/VRAM
    // without synchronously dumping 2x ~70 MiB `.q4p` files before Token 1 on every chat turn (#14645).
    serverArgs.push("--prefix-snapshot-load", cleanSnapshotLoadPath);
  } else if (autoPrefixCache) {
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
    localKvReservePct,
    autoPrefixCache,
    prefixSnapshotLoadPath: cleanSnapshotLoadPath,
  };
}

export function describeCompanionSkipLog(modelPath: string, mtpPath: string | null): string {
  return `${path.basename(modelPath)} already embeds a NextN MTP block; skipping companion ${path.basename(mtpPath ?? "")}`;
}

const QWEN4_SNAPSHOT_BIN_MIN_BYTES = 64;
const QWEN4_SNAPSHOT_INDEX_FILENAME = "snapshot-a-index.json";
const QWEN4_LATEST_Q4P_FILENAME = "prefix-latest.q4p";
const DEFAULT_MAX_RETAINED_SNAPSHOT_BINS = 6;

export interface Qwen4SnapshotAIndexEntry {
  readonly snapshotSha256: string;
  readonly snapshotFileName: string;
  readonly updatedAtMs: number;
  readonly byteLength: number;
  readonly reasoningEffort: string;
  readonly toolCount: number;
}

interface Qwen4SnapshotAIndexFile {
  readonly version: 1;
  readonly entries: Record<string, Qwen4SnapshotAIndexEntry>;
}

/**
 * Validates that a persisted Qwen4 prefix snapshot file (`prefix-<sha256>.bin` or `prefix-latest.q4p`)
 * exists on disk, is at least 64 bytes, and carries a recognized Psionic `mmap` / disk snapshot magic
 * (`QW4PMMAP`, `Q4DSKSNP`, or `PSENC`).
 */
export function isValidQwen4SnapshotBinFile(filePath: string | null | undefined): boolean {
  if (!filePath || filePath.trim().length === 0) return false;
  let fd: number | null = null;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < QWEN4_SNAPSHOT_BIN_MIN_BYTES) return false;
    fd = fs.openSync(filePath, "r");
    const head = Buffer.allocUnsafe(8);
    const read = fs.readSync(fd, head, 0, 8, 0);
    if (read < 6) return false;
    const magic8 = head.toString("ascii", 0, 8);
    if (magic8 === "QW4PMMAP" || magic8 === "Q4DSKSNP") return true;
    if (head.subarray(0, 5).toString("ascii") === "PSENC") return true;
    return false;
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

/**
 * Computes a fast `< 1 ms` deterministic model identity key from a GGUF checkpoint's
 * `(basename, byteSize, mtimeNs/mtimeMs, first-64KiB SHA-256)` without hashing 22 GB synchronously on boot.
 */
export function buildQwen4ModelIdentityKeySync(modelPath: string | null | undefined): string {
  const clean = modelPath?.trim() ?? "";
  if (!clean) return "none";
  let fd: number | null = null;
  try {
    const st = fs.statSync(clean);
    if (!st.isFile() || st.size <= 0) return `missing:${path.basename(clean)}`;
    fd = fs.openSync(clean, "r");
    const scanLen = Math.min(GGUF_HEADER_SCAN_BYTES, st.size);
    const buf = Buffer.allocUnsafe(scanLen);
    const bytesRead = fs.readSync(fd, buf, 0, scanLen, 0);
    const headerSha = crypto
      .createHash("sha256")
      .update(buf.subarray(0, Math.max(0, bytesRead)))
      .digest("hex");
    return `${path.basename(clean)}:${st.size}:${Math.trunc(st.mtimeMs)}:${headerSha}`;
  } catch {
    return `unreadable:${path.basename(clean)}`;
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

export interface Qwen4SnapshotAConfigKeyInput {
  readonly modelIdentityKey: string;
  readonly backend: string;
  readonly mtpActive: boolean;
  readonly mmprojActive: boolean;
  readonly loraIdentityKey?: string | null | undefined;
  readonly chatTemplateIdentityKey?: string | null | undefined;
  readonly cwd?: string | null | undefined;
}

export function computeQwen4SnapshotAConfigKey(input: Qwen4SnapshotAConfigKeyInput): string {
  const payload = JSON.stringify({
    v: 1,
    modelIdentityKey: input.modelIdentityKey,
    backend: input.backend,
    mtpActive: input.mtpActive,
    mmprojActive: input.mmprojActive,
    loraIdentityKey: input.loraIdentityKey ?? "",
    chatTemplateIdentityKey: input.chatTemplateIdentityKey ?? "",
    cwd: input.cwd ?? "",
  });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

export function resolveQwen4SnapshotABinPath(
  prefixCacheDir: string,
  snapshotSha256: string,
): string {
  const cleanSha = snapshotSha256.trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  return path.join(prefixCacheDir, `prefix-${cleanSha}.bin`);
}

function readSnapshotAIndexObject(prefixCacheDir: string): Qwen4SnapshotAIndexFile {
  const indexPath = path.join(prefixCacheDir, QWEN4_SNAPSHOT_INDEX_FILENAME);
  try {
    const raw = fs.readFileSync(indexPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<Qwen4SnapshotAIndexFile>;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.entries === "object" &&
      parsed.entries !== null &&
      !Array.isArray(parsed.entries)
    ) {
      return {
        version: 1,
        entries: { ...(parsed.entries as Record<string, Qwen4SnapshotAIndexEntry>) },
      };
    }
  } catch {
    // Missing or unreadable index falls back to empty.
  }
  return { version: 1, entries: {} };
}

export function readQwen4SnapshotALoadPathFromIndex(
  prefixCacheDir: string,
  configKey: string,
  expectedSnapshotSha256?: string | null | undefined,
): { readonly snapshotPath: string; readonly snapshotSha256: string } | null {
  if (expectedSnapshotSha256 && /^[0-9a-f]{64}$/i.test(expectedSnapshotSha256.trim())) {
    const sha = expectedSnapshotSha256.trim().toLowerCase();
    const directPath = resolveQwen4SnapshotABinPath(prefixCacheDir, sha);
    if (isValidQwen4SnapshotBinFile(directPath)) {
      return { snapshotPath: directPath, snapshotSha256: sha };
    }
    return null;
  }
  const idx = readSnapshotAIndexObject(prefixCacheDir);
  const entry = idx.entries[configKey];
  if (!entry || typeof entry.snapshotFileName !== "string" || !entry.snapshotSha256) {
    return null;
  }
  const candidatePath = path.join(prefixCacheDir, path.basename(entry.snapshotFileName));
  if (!isValidQwen4SnapshotBinFile(candidatePath)) {
    return null;
  }
  return {
    snapshotPath: candidatePath,
    snapshotSha256: entry.snapshotSha256,
  };
}

export function promoteLatestQ4pToSnapshotABin(input: {
  readonly prefixCacheDir: string;
  readonly configKey: string;
  readonly snapshotSha256: string;
  readonly reasoningEffort: string;
  readonly toolCount: number;
  readonly maxRetainedBins?: number | undefined;
}): {
  readonly promoted: boolean;
  readonly snapshotPath: string | null;
  readonly byteLength: number;
} {
  const cleanSha = input.snapshotSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanSha)) {
    return { promoted: false, snapshotPath: null, byteLength: 0 };
  }
  try {
    fs.mkdirSync(input.prefixCacheDir, { recursive: true });
  } catch {
    return { promoted: false, snapshotPath: null, byteLength: 0 };
  }

  const latestQ4pPath = path.join(input.prefixCacheDir, QWEN4_LATEST_Q4P_FILENAME);
  const targetBinPath = resolveQwen4SnapshotABinPath(input.prefixCacheDir, cleanSha);
  const targetFileName = path.basename(targetBinPath);

  let promotedValid = false;
  if (isValidQwen4SnapshotBinFile(latestQ4pPath)) {
    const tmpPath = `${targetBinPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.copyFileSync(latestQ4pPath, tmpPath);
      fs.renameSync(tmpPath, targetBinPath);
      promotedValid = isValidQwen4SnapshotBinFile(targetBinPath);
    } catch {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  } else if (isValidQwen4SnapshotBinFile(targetBinPath)) {
    promotedValid = true;
  }

  if (!promotedValid) {
    return { promoted: false, snapshotPath: null, byteLength: 0 };
  }

  let byteLength = 0;
  try {
    byteLength = fs.statSync(targetBinPath).size;
  } catch {
    return { promoted: false, snapshotPath: null, byteLength: 0 };
  }

  const nowMs = Date.now();
  const prevIdx = readSnapshotAIndexObject(input.prefixCacheDir);
  const nextEntries: Record<string, Qwen4SnapshotAIndexEntry> = {
    ...prevIdx.entries,
    [input.configKey]: {
      snapshotSha256: cleanSha,
      snapshotFileName: targetFileName,
      updatedAtMs: nowMs,
      byteLength,
      reasoningEffort: input.reasoningEffort,
      toolCount: input.toolCount,
    },
  };

  // Prune stale index entries & bounded LRU `.bin` files on disk so cache dir never grows unboundedly.
  const maxRetained = Math.max(1, Math.min(24, input.maxRetainedBins ?? DEFAULT_MAX_RETAINED_SNAPSHOT_BINS));
  const sortedConfigKeys = Object.keys(nextEntries).sort(
    (a, b) => (nextEntries[b]?.updatedAtMs ?? 0) - (nextEntries[a]?.updatedAtMs ?? 0),
  );
  const keepFileNames = new Set<string>([targetFileName]);
  const prunedEntries: Record<string, Qwen4SnapshotAIndexEntry> = {};
  for (const k of sortedConfigKeys) {
    const item = nextEntries[k]!;
    if (keepFileNames.size < maxRetained || keepFileNames.has(item.snapshotFileName)) {
      keepFileNames.add(item.snapshotFileName);
      prunedEntries[k] = item;
    }
  }

  const indexPath = path.join(input.prefixCacheDir, QWEN4_SNAPSHOT_INDEX_FILENAME);
  const tmpIndexPath = `${indexPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(
      tmpIndexPath,
      `${JSON.stringify({ version: 1, entries: prunedEntries }, null, 2)}\n`,
      "utf8",
    );
    fs.renameSync(tmpIndexPath, indexPath);
  } catch {
    try {
      fs.rmSync(tmpIndexPath, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }

  try {
    for (const file of fs.readdirSync(input.prefixCacheDir)) {
      if (/^prefix-[0-9a-f]{64}\.bin$/i.test(file) && !keepFileNames.has(file)) {
        fs.rmSync(path.join(input.prefixCacheDir, file), { force: true });
      } else if (/^prefix-.*\.q4p$/i.test(file)) {
        fs.rmSync(path.join(input.prefixCacheDir, file), { force: true });
      }
    }
  } catch {
    // Ignore best-effort cache prune errors.
  }

  return {
    promoted: true,
    snapshotPath: targetBinPath,
    byteLength,
  };
}
