// Firm reason: 6 (Extracted Electron Psionic store types, GGUF header validator, SHA-256 verifier, and HTTP Range streamer #14343).

import { Effect, FileSystem, Option, Path, PlatformError, Schema } from "effect";
import {
  readJsonFileEffect,
  writeJsonAtomicEffect
} from "@openagentsinc/shared/node/effect-filesystem.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  describeNonChatArtifactRefusal,
  inspectLocalGgufFile,
  type GgufInspection,
} from "./ggufInspector.ts";
import {
  isRetryableStatus,
  sleep,
} from "./storeHelpers.ts";
import type { LocalModelDownloadSource } from "@openagentsinc/shared/desktop-host-bridge.ts";
import {
  resolveVariantModelFamily,
  type PsionicCompanionFile,
  type PsionicModelShard,
  type PsionicModelVariant,
} from "./catalog.ts";
import { resolveSwarmLocatorWithFallback } from "./nostrfaceClient.ts";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export type ExpectedGgufArchitecture =
  | "inkling2_loop"
  | "qwen4exp"
  | "nemotron_decision"
  | "zealot_feq8"
  | "nemochonk"
  | "muse-glimmer";

/**
 * Validates a GGUF v3 checkpoint (magic `"GGUF"`, version 3, `general.architecture` matching
 * `"inkling2_loop"` or `"qwen4exp"`) or overlay file (GGUF LoRA adapter or Maple safetensors overlay).
 * Returns `null` when valid, or a descriptive error string otherwise.
 */
export async function validateGGUFHeader(
  filePath: string,
  expectOverlay: boolean,
  expectedArch: ExpectedGgufArchitecture = "inkling2_loop",
): Promise<string | null> {
  const baseName = path.basename(filePath);
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(131_072);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);

    if (head.length < 24) {
      return `${baseName} is too small to be a valid GGUF file.`;
    }

    if (expectedArch === "zealot_feq8") {
      if (head.length < 24) {
        return `${baseName} is too small to be a valid Zealot FeQ8 checkpoint.`;
      }
      return null;
    }

    if (
      expectedArch === "nemotron_decision" ||
      expectedArch === "nemochonk" ||
      (expectedArch === "muse-glimmer" && !expectOverlay && filePath.toLowerCase().endsWith(".safetensors"))
    ) {
      const headerLen = head.readBigUInt64LE(0);
      if (headerLen < 2n || headerLen > 67_108_864n || head[8] !== 0x7b) {
        return `${baseName} is not a valid safetensors checkpoint (bad header).`;
      }
      return null;
    }

    if (expectOverlay && filePath.toLowerCase().endsWith(".safetensors")) {
      const headerLen = head.readBigUInt64LE(0);
      if (headerLen < 2n || headerLen > 67_108_864n || head[8] !== 0x7b) {
        return `${baseName} is not a valid safetensors attention overlay.`;
      }
      if (!head.includes(Buffer.from("model.llm.layers.0.attn.wq_du.weight", "utf8"))) {
        return `${baseName} is missing Inkling 2 Mini attention overlay tensors.`;
      }
      return null;
    }

    if (
      head[0] !== 0x47 ||
      head[1] !== 0x47 ||
      head[2] !== 0x55 ||
      head[3] !== 0x46
    ) {
      return `${baseName} is not a valid GGUF file (bad magic header).`;
    }

    const version = head.readUInt32LE(4);
    if (version !== 3) {
      return `${baseName} has unsupported GGUF version v${version} (expected v3).`;
    }

    const tensorCount = head.readBigUInt64LE(8);
    const kvCount = head.readBigUInt64LE(16);
    if (tensorCount <= 10_000_000n && kvCount > 0n && kvCount <= 1_000_000n) {
      const inspected = await inspectLocalGgufFile(filePath);
      if (!inspected.ok) {
        return inspected.message;
      }
      const info: GgufInspection = inspected.inspection;
      if (expectOverlay) {
        if (info.kind !== "lora_adapter") {
          return `${baseName} does not appear to be a GGUF LoRA adapter (detected kind '${info.kind}').`;
        }
        return null;
      }
      if (info.kind !== "chat") {
        return (
          describeNonChatArtifactRefusal(info.kind, baseName) ??
          `${baseName} is a '${info.kind}' artifact rather than a base chat checkpoint.`
        );
      }
      if (expectedArch === "qwen4exp" && info.architecture !== "qwen4exp") {
        return `${baseName} is not a Qwen4 35B-A3B checkpoint (expected GGUF v3 architecture 'qwen4exp', got '${info.architecture ?? "unknown"}').`;
      }
      if (expectedArch === "muse-glimmer" && info.architecture !== "muse-glimmer") {
        return `${baseName} is not a Muse Glimmer 1.5 checkpoint (expected GGUF v3 architecture 'muse-glimmer', got '${info.architecture ?? "unknown"}').`;
      }
      if (expectedArch === "inkling2_loop" && info.architecture !== "inkling2_loop") {
        return `${baseName} is not an Inkling 2 Mini checkpoint (expected GGUF v3 architecture 'inkling2_loop', got '${info.architecture ?? "unknown"}').`;
      }
      return null;
    }

    if (expectOverlay) {
      const hasLora =
        head.includes(Buffer.from("lora", "utf8")) ||
        head.includes(Buffer.from("adapter", "utf8"));
      if (!hasLora) {
        return `${baseName} does not appear to be a GGUF LoRA adapter.`;
      }
      return null;
    }

    if (expectedArch === "qwen4exp") {
      if (!head.includes(Buffer.from("qwen4exp", "utf8"))) {
        return `${baseName} is not a Qwen4 35B-A3B checkpoint (expected GGUF v3 architecture 'qwen4exp').`;
      }
      return null;
    }

    if (expectedArch === "muse-glimmer") {
      if (!head.includes(Buffer.from("muse-glimmer", "utf8"))) {
        return `${baseName} is not a Muse Glimmer 1.5 checkpoint (expected GGUF v3 architecture 'muse-glimmer').`;
      }
      return null;
    }

    if (!head.includes(Buffer.from("inkling2_loop", "utf8"))) {
      return `${baseName} is not an Inkling 2 Mini checkpoint (expected GGUF v3 architecture 'inkling2_loop').`;
    }
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Could not open ${baseName} to validate GGUF header: ${message}`;
  } finally {
    if (fh) {
      await fh.close().catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
    }
  }
}

export function expectedArchitectureForVariant(
  variant: Pick<PsionicModelVariant, "id" | "modelFamily">,
): ExpectedGgufArchitecture {
  const family = resolveVariantModelFamily(variant);
  if (family === "qwen4-35b-a3b") return "qwen4exp";
  if (family === "nemotron-3.5-decision-8b") return "nemotron_decision";
  if (family === "zealot-gate-96m") return "zealot_feq8";
  if (family === "mistral-5-nano") return "nemochonk";
  if (family === "muse-glimmer-1.5") return "muse-glimmer";
  return "inkling2_loop";
}

export function readVerifiedCompanionManifestFromDisk(opts: {
  readonly companion: PsionicCompanionFile;
  readonly manifestPath: string;
  readonly companionPath: string;
  readonly defaultLoops: number;
}): PsionicManifest | null {
  let raw: string;
  let stat: fs.Stats;
  try {
    raw = fs.readFileSync(opts.manifestPath, "utf8");
    stat = fs.statSync(opts.companionPath);
  } catch {
    return null;
  }
  let parsed: Partial<PsionicManifest>;
  try {
    parsed = JSON.parse(raw) as Partial<PsionicManifest>;
  } catch {
    return null;
  }
  if (
    parsed.verified !== true ||
    parsed.model_id !== opts.companion.id ||
    parsed.weights !== opts.companion.fileName ||
    typeof parsed.bytes !== "number" ||
    typeof parsed.mtime !== "number" ||
    typeof parsed.sha256 !== "string" ||
    parsed.sha256.length === 0
  ) {
    return null;
  }
  if (opts.companion.sha256 && parsed.sha256.toLowerCase() !== opts.companion.sha256.toLowerCase()) {
    return null;
  }
  const diskMtimeSec = Math.floor(stat.mtimeMs / 1000);
  if (stat.size !== parsed.bytes || diskMtimeSec !== parsed.mtime) {
    return null;
  }
  return {
    model_id: parsed.model_id,
    weights: parsed.weights,
    bytes: parsed.bytes,
    sha256: parsed.sha256.toLowerCase(),
    mtime: parsed.mtime,
    verified: true,
    loops: typeof parsed.loops === "number" ? parsed.loops : opts.defaultLoops,
    verified_at: typeof parsed.verified_at === "number" ? parsed.verified_at : diskMtimeSec,
  };
}

export async function inspectManifestGgufMetaOnDisk(
  filePath: string,
): Promise<PsionicManifestGgufMeta | undefined> {
  try {
    const fh = await fsp.open(filePath, "r");
    try {
      const hdr = Buffer.alloc(24);
      const { bytesRead } = await fh.read(hdr, 0, 24, 0);
      if (bytesRead < 24) return undefined;
      if (hdr[0] !== 0x47 || hdr[1] !== 0x47 || hdr[2] !== 0x55 || hdr[3] !== 0x46) {
        return undefined;
      }
      const tensorCount = hdr.readBigUInt64LE(8);
      const kvCount = hdr.readBigUInt64LE(16);
      if (tensorCount > 10_000_000n || kvCount === 0n || kvCount > 1_000_000n) {
        return undefined;
      }
    } finally {
      await fh.close().catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
    }
    const res = await inspectLocalGgufFile(filePath);
    if (!res.ok) return undefined;
    const info: GgufInspection = res.inspection;
    return {
      architecture: info.architecture,
      quantization: info.quantizationLabel,
      block_count: info.blockCount,
      context_length: info.maxContextLength,
      template_sha256: info.templateSignals.sha256,
    };
  } catch {
    return undefined;
  }
}

export interface PsionicManifestShard {
  fileName: string;
  bytes: number;
  sha256: string;
  mtime: number;
}

export interface PsionicManifestGgufMeta {
  architecture: string | null;
  quantization: string | null;
  block_count: number | null;
  context_length: number | null;
  template_sha256: string | null;
}

/** Legacy-compatible manifest.json schema shared with Swift/Coax stores (+ optional multi-shard metadata). */
export interface PsionicManifest {
  model_id: string;
  weights: string;
  bytes: number;
  sha256: string;
  mtime: number;
  verified: boolean;
  loops: number;
  verified_at: number;
  shards?: readonly PsionicManifestShard[];
  gguf_meta?: PsionicManifestGgufMeta;
}

export type PsionicVariantInstallState =
  | "not_installed"
  | "downloading"
  | "paused"
  | "verifying"
  | "ready"
  | "error";

export interface PsionicDownloadProgress {
  variantId: string;
  phase: "downloading" | "verifying";
  downloadedBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  etaSeconds: number | null;
  verifyPct: number;
  source?: LocalModelDownloadSource | undefined;
  connectedPeers?: number | undefined;
  lanPeers?: number | undefined;
  seeders?: number | undefined;
  swarmBytes?: number | undefined;
  hfBytes?: number | undefined;
}

export interface PsionicVariantStatus {
  variantId: string;
  state: PsionicVariantInstallState;
  installed: boolean;
  weightsPath: string;
  partPath: string;
  manifestPath: string;
  manifest: PsionicManifest | null;
  downloadedBytes: number;
  totalBytes: number;
  verifyPct: number;
  error: string | null;
}

export interface PsionicCompanionStatus {
  id: string;
  fileName: string;
  state: PsionicVariantInstallState;
  installed: boolean;
  verified: boolean;
  path: string;
  partPath: string;
  bytes: number;
  expectedBytes: number;
  downloadedBytes: number;
  verifyPct: number;
  sha256: string;
  description: string;
  error: string | null;
}

export interface PsionicSecretStorage {
  save(token: string): Promise<void>;
  load(): Promise<string | null>;
  clear(): Promise<void>;
}

export interface PsionicStoreOptions {
  rootDir?: string;
  homeDir?: string;
  catalog?: readonly PsionicModelVariant[];
  companion?: PsionicCompanionFile;
  companions?: readonly PsionicCompanionFile[];
  fetchFn?: typeof fetch;
  secretStorage?: PsionicSecretStorage;
  env?: NodeJS.ProcessEnv;
  progressIntervalMs?: number;
  retryDelayMs?: number;
  maxRetries?: number;
  verifyChunkBytes?: number;
  freeDiskBytesFn?: (targetPath: string) => number;
  swarmBinaryPath?: string | null | undefined;
  getHfFirst?: (() => boolean) | undefined;
  swarmExtraPeers?: readonly string[] | undefined;
  swarmDisableLsd?: boolean | undefined;
  swarmDisableDht?: boolean | undefined;
  swarmGraceMs?: number | undefined;
  onBeforeUnlinkPaths?: ((paths: readonly string[]) => Promise<void>) | undefined;
}

export interface DeleteVariantOptions {
  isTurnActive?: () => boolean;
  stopServer?: () => Promise<void>;
}

export interface VerifyFileResult {
  ok: boolean;
  bytes: number;
  sha256: string;
  error: string | null;
}

const EMA_ALPHA = 0.25;

export async function verifyFileSha256OnDisk(opts: {
  readonly filePath: string;
  readonly expectedSha256: string;
  readonly variantId: string;
  readonly verifyChunkBytes: number;
  readonly progressIntervalMs: number;
  readonly aggregate?: { readonly offsetBytes: number; readonly grandTotalBytes: number };
  readonly onProgress: (pct: number, progress: PsionicDownloadProgress) => void;
}): Promise<VerifyFileResult> {
  const stat = await fsp.stat(opts.filePath);
  const fileTotal = stat.size;
  const grandTotal = opts.aggregate?.grandTotalBytes ?? fileTotal;
  const baseOffset = opts.aggregate?.offsetBytes ?? 0;
  const hash = crypto.createHash("sha256");
  let processed = 0;
  let lastEmitAt = 0;

  const emitVerify = (force: boolean) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < opts.progressIntervalMs) {
      return;
    }
    lastEmitAt = now;
    const doneBytes = baseOffset + processed;
    const pct =
      grandTotal > 0 ? Math.min(100, Math.round((doneBytes / grandTotal) * 100)) : 100;
    opts.onProgress(pct, {
      variantId: opts.variantId,
      phase: "verifying",
      downloadedBytes: doneBytes,
      totalBytes: grandTotal,
      bytesPerSec: 0,
      etaSeconds: null,
      verifyPct: pct,
    });
  };

  emitVerify(true);

  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(opts.filePath, "r");
    const buf = Buffer.allocUnsafe(opts.verifyChunkBytes);
    while (processed < fileTotal) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, processed);
      if (bytesRead <= 0) break;
      hash.update(buf.subarray(0, bytesRead));
      processed += bytesRead;
      emitVerify(false);
    }
  } finally {
    if (fh) {
      await fh.close().catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
    }
  }

  const digest = hash.digest("hex").toLowerCase();
  emitVerify(true);

  if (opts.expectedSha256 && digest !== opts.expectedSha256.toLowerCase()) {
    return {
      ok: false,
      bytes: processed,
      sha256: digest,
      error: `SHA-256 mismatch for ${path.basename(opts.filePath)} (expected ${opts.expectedSha256.toLowerCase()}, got ${digest}).`,
    };
  }

  return { ok: true, bytes: processed, sha256: digest, error: null };
}

export async function streamRangeUrlToPartFile(opts: {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly downloadURL: string;
  readonly expectedBytes: number;
  readonly diskHeadroomBytes: number;
  readonly requiresHFToken: boolean;
  readonly httpRangeEnd: number | null;
  readonly dir: string;
  readonly partPath: string;
  readonly signal: AbortSignal;
  readonly aggregateOffsetBytes?: number;
  readonly aggregateTotalBytes?: number;
  readonly fetchFn: typeof fetch;
  readonly freeDiskBytesFn: (targetPath: string) => number;
  readonly hfToken: string | null;
  readonly maxRetries: number;
  readonly retryDelayMs: number;
  readonly progressIntervalMs: number;
  readonly onProgress: (progress: PsionicDownloadProgress) => void;
}): Promise<void> {
  const { dir, partPath: pPath, signal } = opts;
  const aggOffset = opts.aggregateOffsetBytes ?? 0;
  await fsp.mkdir(dir, { recursive: true });

  let curBytes = 0;
  try {
    curBytes = (await fsp.stat(pPath)).size;
  } catch {
    curBytes = 0;
  }

  if (opts.expectedBytes > 0 && curBytes > opts.expectedBytes) {
    await fsp.rm(pPath, { force: true });
    curBytes = 0;
  }

  const remainingBytes = Math.max(0, opts.expectedBytes - curBytes);
  const requiredFree = remainingBytes + opts.diskHeadroomBytes;
  const freeBytes = opts.freeDiskBytesFn(dir);
  if (freeBytes > 0 && freeBytes < requiredFree) {
    throw new Error(
      `Insufficient free disk space for ${opts.name}: need ${requiredFree} bytes, only ${freeBytes} bytes available.`,
    );
  }

  const headers: Record<string, string> = {};
  if (opts.hfToken) {
    headers.Authorization = `Bearer ${opts.hfToken}`;
  } else if (opts.requiresHFToken) {
    throw new Error(
      `${opts.name} requires a Hugging Face token. Configure a token before downloading.`,
    );
  }

  let attempt = 0;
  let emaBytesPerSec = 0;

  while (opts.expectedBytes === 0 || curBytes < opts.expectedBytes) {
    if (signal.aborted) {
      throw new Error("Aborted");
    }

    const reqHeaders: Record<string, string> = { ...headers };
    if (curBytes > 0 || opts.httpRangeEnd !== null) {
      const rangeEnd = opts.httpRangeEnd !== null ? String(opts.httpRangeEnd) : "";
      reqHeaders.Range = `bytes=${curBytes}-${rangeEnd}`;
    }

    let response: Response;
    try {
      response = await opts.fetchFn(opts.downloadURL, {
        method: "GET",
        headers: reqHeaders,
        redirect: "follow",
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      attempt += 1;
      if (attempt > opts.maxRetries) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Network error downloading ${opts.fileName}: ${msg}`);
      }
      await sleep(opts.retryDelayMs * attempt, signal);
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Access denied (HTTP ${response.status}) for ${opts.fileName}. Check your Hugging Face token.`,
      );
    }

    if (response.status === 416) {
      if (opts.expectedBytes > 0 && curBytes === opts.expectedBytes) {
        break;
      }
      await fsp.rm(pPath, { force: true });
      curBytes = 0;
      attempt += 1;
      if (attempt > opts.maxRetries) {
        throw new Error(`HTTP 416 Range Not Satisfiable for ${opts.fileName}.`);
      }
      continue;
    }

    if (isRetryableStatus(response.status)) {
      attempt += 1;
      if (attempt > opts.maxRetries) {
        throw new Error(
          `Download failed for ${opts.fileName} after ${opts.maxRetries} retries (HTTP ${response.status}).`,
        );
      }
      await sleep(opts.retryDelayMs * attempt, signal);
      continue;
    }

    if (response.status !== 200 && response.status !== 206) {
      throw new Error(
        `Unexpected HTTP ${response.status} while downloading ${opts.fileName}.`,
      );
    }

    let append = curBytes > 0 && response.status === 206;
    if (curBytes > 0 && response.status === 200) {
      curBytes = 0;
      append = false;
    }

    const contentLengthHeader = response.headers.get("content-length");
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
    const singleTotalBytes =
      opts.expectedBytes > 0
        ? opts.expectedBytes
        : contentLength > 0
          ? curBytes + contentLength
          : 0;
    const totalBytes = opts.aggregateTotalBytes ?? singleTotalBytes;

    if (!response.body) {
      throw new Error(`Empty response body while downloading ${opts.fileName}.`);
    }

    const writer = fs.createWriteStream(pPath, { flags: append ? "a" : "w" });
    const reader = response.body.getReader();

    let lastTickAt = Date.now();
    let lastTickBytes = curBytes;
    let streamFailed = false;

    const emitDownloadProgress = (force: boolean) => {
      const now = Date.now();
      const elapsedMs = now - lastTickAt;
      if (!force && elapsedMs < opts.progressIntervalMs) {
        return;
      }
      if (elapsedMs > 0) {
        const instRate = ((curBytes - lastTickBytes) * 1000) / elapsedMs;
        emaBytesPerSec =
          emaBytesPerSec === 0
            ? instRate
            : EMA_ALPHA * instRate + (1 - EMA_ALPHA) * emaBytesPerSec;
        lastTickAt = now;
        lastTickBytes = curBytes;
      }
      const reportedDownloaded = aggOffset + curBytes;
      const rem = totalBytes > 0 ? Math.max(0, totalBytes - reportedDownloaded) : 0;
      const etaSeconds =
        totalBytes > 0 && emaBytesPerSec > 0 ? Math.ceil(rem / emaBytesPerSec) : null;
      opts.onProgress({
        variantId: opts.id,
        phase: "downloading",
        downloadedBytes: reportedDownloaded,
        totalBytes,
        bytesPerSec: Math.round(emaBytesPerSec),
        etaSeconds,
        verifyPct: 0,
      });
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (!writer.write(value)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                writer.off("error", onError);
                resolve();
              };
              const onError = (err: Error) => {
                writer.off("drain", onDrain);
                reject(err);
              };
              writer.once("drain", onDrain);
              writer.once("error", onError);
            });
          }
          curBytes += value.byteLength;
          emitDownloadProgress(false);
        }
      }
      await new Promise<void>((resolve, reject) => {
        const onFinish = () => {
          writer.off("error", onError);
          resolve();
        };
        const onError = (err: Error) => {
          writer.off("finish", onFinish);
          reject(err);
        };
        writer.once("finish", onFinish);
        writer.once("error", onError);
        writer.end();
      });
      emitDownloadProgress(true);
    } catch (err) {
      writer.destroy();
      await reader.cancel().catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
      if (signal.aborted) {
        throw err;
      }
      streamFailed = true;
      attempt += 1;
      if (attempt > opts.maxRetries) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Stream interrupted downloading ${opts.fileName}: ${msg}`);
      }
      await sleep(opts.retryDelayMs * attempt, signal);
    }

    if (!streamFailed) {
      if (opts.expectedBytes === 0 || curBytes >= opts.expectedBytes) {
        break;
      }
      attempt += 1;
      if (attempt > opts.maxRetries) {
        throw new Error(
          `Download truncated for ${opts.fileName}: received ${curBytes} of ${opts.expectedBytes} bytes.`,
        );
      }
      await sleep(opts.retryDelayMs * attempt, signal);
    }
  }
}

export function readVerifiedVariantManifestFromDisk(opts: {
  readonly variant: PsionicModelVariant;
  readonly candidateManifestPaths: readonly string[];
  readonly weightsPath: string;
  readonly shardWeightsPath: (shard: NonNullable<PsionicModelVariant["shards"]>[number]) => string;
  readonly defaultLoops: number;
}): PsionicManifest | null {
  const { variant: v } = opts;
  let raw: string | null = null;
  for (const candidate of opts.candidateManifestPaths) {
    try {
      const text = fs.readFileSync(candidate, "utf8");
      const peek = JSON.parse(text) as Partial<PsionicManifest>;
      if (peek.model_id === v.id) {
        raw = text;
        break;
      }
    } catch (err) { recordNonFatalError("sidecars/storeIo", err) }
  }
  if (raw === null) return null;

  let parsed: Partial<PsionicManifest>;
  try {
    parsed = JSON.parse(raw) as Partial<PsionicManifest>;
  } catch {
    return null;
  }

  if (
    parsed.verified !== true ||
    parsed.model_id !== v.id ||
    parsed.weights !== v.fileName ||
    typeof parsed.bytes !== "number" ||
    typeof parsed.mtime !== "number" ||
    typeof parsed.sha256 !== "string" ||
    parsed.sha256.length === 0
  ) {
    return null;
  }

  if (v.sha256 && parsed.sha256.toLowerCase() !== v.sha256.toLowerCase()) {
    return null;
  }

  if (v.shards && v.shards.length > 0) {
    if (!Array.isArray(parsed.shards) || parsed.shards.length !== v.shards.length) {
      return null;
    }
    let totalDiskBytes = 0;
    const verifiedShards: PsionicManifestShard[] = [];
    for (let i = 0; i < v.shards.length; i += 1) {
      const specShard = v.shards[i]!;
      const recShard = parsed.shards[i];
      if (
        !recShard ||
        recShard.fileName !== specShard.fileName ||
        typeof recShard.bytes !== "number" ||
        typeof recShard.mtime !== "number" ||
        typeof recShard.sha256 !== "string"
      ) {
        return null;
      }
      if (
        specShard.sha256 &&
        recShard.sha256.toLowerCase() !== specShard.sha256.toLowerCase()
      ) {
        return null;
      }
      let sStat: fs.Stats;
      try {
        sStat = fs.statSync(opts.shardWeightsPath(specShard));
      } catch {
        return null;
      }
      const shardMtimeSec = Math.floor(sStat.mtimeMs / 1000);
      if (sStat.size !== recShard.bytes || shardMtimeSec !== recShard.mtime) {
        return null;
      }
      totalDiskBytes += sStat.size;
      verifiedShards.push({
        fileName: recShard.fileName,
        bytes: recShard.bytes,
        sha256: recShard.sha256.toLowerCase(),
        mtime: recShard.mtime,
      });
    }
    if (totalDiskBytes !== parsed.bytes) {
      return null;
    }
    return {
      model_id: parsed.model_id,
      weights: parsed.weights,
      bytes: parsed.bytes,
      sha256: parsed.sha256.toLowerCase(),
      mtime: parsed.mtime,
      verified: true,
      loops: typeof parsed.loops === "number" ? parsed.loops : opts.defaultLoops,
      verified_at: typeof parsed.verified_at === "number" ? parsed.verified_at : parsed.mtime,
      shards: verifiedShards,
      ...(parsed.gguf_meta && typeof parsed.gguf_meta === "object"
        ? { gguf_meta: parsed.gguf_meta }
        : {}),
    };
  }

  let weightsStat: fs.Stats;
  try {
    weightsStat = fs.statSync(opts.weightsPath);
  } catch {
    return null;
  }

  const diskMtimeSec = Math.floor(weightsStat.mtimeMs / 1000);
  if (weightsStat.size !== parsed.bytes || diskMtimeSec !== parsed.mtime) {
    return null;
  }

  return {
    model_id: parsed.model_id,
    weights: parsed.weights,
    bytes: parsed.bytes,
    sha256: parsed.sha256.toLowerCase(),
    mtime: parsed.mtime,
    verified: true,
    loops: typeof parsed.loops === "number" ? parsed.loops : opts.defaultLoops,
    verified_at: typeof parsed.verified_at === "number" ? parsed.verified_at : diskMtimeSec,
    ...(parsed.gguf_meta && typeof parsed.gguf_meta === "object"
      ? { gguf_meta: parsed.gguf_meta }
      : {}),
  };
}


export interface DownloadUrlToPartWithSwarmOptions {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly downloadURL: string;
  readonly expectedBytes: number;
  readonly sha256?: string | undefined;
  readonly swarm?: import("./catalog.ts").SwarmLocator | undefined;
  readonly gateTarget?: string | undefined;
  readonly diskHeadroomBytes: number;
  readonly requiresHFToken: boolean;
  readonly httpRangeEnd: number | null;
  readonly dir: string;
  readonly partPath: string;
  readonly signal: AbortSignal;
  readonly aggregateOffsetBytes?: number | undefined;
  readonly aggregateTotalBytes?: number | undefined;
  readonly hfToken: string | null;
  readonly swarmBinaryPath: string | null;
  readonly hasCustomFetchFn: boolean;
  readonly explicitSwarmBinary: boolean;
  readonly env: NodeJS.ProcessEnv;
  readonly getHfFirst?: (() => boolean) | undefined;
  readonly swarmExtraPeers?: readonly string[] | undefined;
  readonly swarmDisableLsd?: boolean | undefined;
  readonly swarmDisableDht?: boolean | undefined;
  readonly swarmGraceMs?: number | undefined;
  readonly fetchFn: typeof fetch;
  readonly freeDiskBytesFn: (targetPath: string) => number;
  readonly maxRetries: number;
  readonly retryDelayMs: number;
  readonly progressIntervalMs: number;
  readonly runSwarmFetchFn: typeof import("./swarmSeedManager.ts").runSwarmFetch;
  readonly onProgress: (progress: PsionicDownloadProgress) => void;
}

function isPlainLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    );
  } catch {
    return false;
  }
}

export async function downloadUrlToPartFileWithSwarm(
  opts: DownloadUrlToPartWithSwarmOptions,
): Promise<void> {
  const targetLen =
    opts.httpRangeEnd !== null && opts.httpRangeEnd >= 0
      ? opts.httpRangeEnd + 1
      : opts.expectedBytes;

  // Fast resume short-circuit: if a contiguous HTTP stream already downloaded the full `.part`
  // file (no sparse `.part.state.json` sidecar), skip re-downloading so multi-shard resumes
  // advance immediately to the next incomplete shard before atomic SHA-256 verification.
  if (targetLen > 0 && !fs.existsSync(`${opts.partPath}.state.json`)) {
    try {
      const existingStat = await fsp.stat(opts.partPath);
      if (existingStat.isFile() && existingStat.size === targetLen) {
        return;
      }
    } catch {
      // .part does not exist yet
    }
  }

  const useSwarm =
    opts.swarmBinaryPath !== null &&
    opts.env["OPENAGENTS_SWARM_DISABLE"] !== "1" &&
    (!opts.hasCustomFetchFn || opts.explicitSwarmBinary) &&
    (!isPlainLoopbackHttpUrl(opts.downloadURL) || opts.explicitSwarmBinary);

  if (useSwarm && opts.swarmBinaryPath) {
    await fsp.mkdir(opts.dir, { recursive: true });
    if (targetLen > 0) {
      let existingBytes = 0;
      try {
        existingBytes = Math.min(targetLen, (await fsp.stat(opts.partPath)).size);
      } catch {
        existingBytes = 0;
      }
      const freeBytes = opts.freeDiskBytesFn(opts.dir);
      const needed = Math.max(0, targetLen - existingBytes) + opts.diskHeadroomBytes;
      if (freeBytes > 0 && freeBytes < needed) {
        throw new Error(
          `Insufficient free disk space for ${opts.name}: need ${needed} bytes, only ${freeBytes} bytes available.`,
        );
      }
    }
    if (opts.requiresHFToken && !opts.hfToken) {
      throw new Error(`Hugging Face token required to download gated model "${opts.name}".`);
    }
    const hfFirst =
      opts.getHfFirst?.() === true ||
      opts.env["OPENAGENTS_HF_FIRST"] === "1" ||
      opts.env["OPENAGENTS_HF_FIRST"] === "true";

    const hasExplicitPeers = Boolean(opts.swarmExtraPeers && opts.swarmExtraPeers.length > 0);
    const canStreamFastHttp =
      opts.downloadURL.startsWith("http") &&
      !isPlainLoopbackHttpUrl(opts.downloadURL) &&
      !hasExplicitPeers &&
      opts.env["OPENAGENTS_SWARM_NO_HANDOFF"] !== "1";

    const resolvedSwarm =
      opts.swarm ??
      (opts.sha256 && !opts.hasCustomFetchFn
        ? await resolveSwarmLocatorWithFallback({
            sha256: opts.sha256,
            env: opts.env,
            fetchFn: opts.fetchFn,
            timeoutMs: 2_000,
          })
        : undefined);

    // If a previous swarm run left a sparse-preallocated `.part` + `.part.state.json` and we are
    // handing off to contiguous HTTP Range streaming, clear both so streaming starts cleanly.
    // Note: when `forcePartUnlink` is true (after `runSwarmFetchFn` has already executed and
    // touched `opts.partPath`), ALWAYS remove `opts.partPath` even if `.part.state.json` was not
    // flushed yet — `openagents-swarm` sparse-preallocates `.part` to `expectedBytes` on startup
    // before writing `.state.json`, which would otherwise fool contiguous HTTP Range resume into
    // treating an all-zero sparse file as 100% downloaded (bad GGUF magic / SHA-256 mismatch).
    const cleanupSparseSwarmPart = async (forcePartUnlink: boolean): Promise<void> => {
      const statePath = `${opts.partPath}.state.json`;
      if (forcePartUnlink || fs.existsSync(statePath)) {
        await fsp.rm(opts.partPath, { force: true }).catch((e) => {
          recordNonFatalError("sidecars/storeIo", e);
        });
        await fsp.rm(statePath, { force: true }).catch((e) => {
          recordNonFatalError("sidecars/storeIo", e);
        });
      }
    };

    // When no BEP 52 swarm locator exists (e.g. safetensors Decision-8B shards) or HF-first is
    // requested, stream directly over persistent HTTP instead of 1 MiB TLS-per-chunk polling.
    const skipSwarmForDirectHttp = canStreamFastHttp && (hfFirst || !resolvedSwarm);

    if (skipSwarmForDirectHttp) {
      await cleanupSparseSwarmPart(false);
    } else {
      const swarmAbort = new AbortController();
      const onParentAbort = (): void => {
        swarmAbort.abort();
      };
      if (opts.signal.aborted) {
        swarmAbort.abort();
      } else {
        opts.signal.addEventListener("abort", onParentAbort, { once: true });
      }

      const rawHandoffEnv = Number.parseInt(
        opts.env["OPENAGENTS_SWARM_NO_PEER_HANDOFF_MS"]?.trim() ?? "",
        10,
      );
      const handoffMs =
        Number.isFinite(rawHandoffEnv) && rawHandoffEnv > 0
          ? rawHandoffEnv
          : Math.max(4_000, (opts.swarmGraceMs ?? 1_500) + 3_500);
      const rawMinBpsEnv = Number.parseInt(
        opts.env["OPENAGENTS_SWARM_MIN_BPS"]?.trim() ?? "",
        10,
      );
      const minSwarmBps =
        Number.isFinite(rawMinBpsEnv) && rawMinBpsEnv >= 0
          ? rawMinBpsEnv
          : 8 * 1024 * 1024; // 8 MiB/s floor; slow 1-2 peer swarms hand off to ~30+ MiB/s persistent HTTP
      const enableNoPeerHandoff =
        canStreamFastHttp && opts.expectedBytes >= 4 * 1024 * 1024;

      let sawSwarmPeer = false;
      let handedOffToFastHttp = false;
      let latestSwarmDownloaded = 0;
      let latestSwarmBps = 0;
      const swarmStartedAt = Date.now();
      const slowSwarmCheckMs = Math.max(handoffMs * 3, 18_000);

      const handoffTimer: ReturnType<typeof setTimeout> | null = enableNoPeerHandoff
        ? setTimeout(() => {
            if (!sawSwarmPeer && !opts.signal.aborted) {
              handedOffToFastHttp = true;
              swarmAbort.abort();
            }
          }, handoffMs)
        : null;

      // Also check after 18s whether connected P2P peers are actually fast enough (>= 8 MiB/s);
      // if a thin swarm is crawling at 2-4 MiB/s while < 25% complete, hand off to persistent HTTP.
      const slowSwarmTimer: ReturnType<typeof setTimeout> | null =
        enableNoPeerHandoff && minSwarmBps > 0 && opts.expectedBytes >= 64 * 1024 * 1024
          ? setTimeout(() => {
              if (opts.signal.aborted || handedOffToFastHttp) return;
              const elapsedSec = Math.max(1, (Date.now() - swarmStartedAt) / 1000);
              const avgBps = Math.max(latestSwarmBps, latestSwarmDownloaded / elapsedSec);
              const pctDone =
                opts.expectedBytes > 0 ? latestSwarmDownloaded / opts.expectedBytes : 0;
              if (pctDone < 0.25 && avgBps < minSwarmBps) {
                handedOffToFastHttp = true;
                swarmAbort.abort();
              }
            }, slowSwarmCheckMs)
          : null;

      try {
        await opts.runSwarmFetchFn({
          binaryPath: opts.swarmBinaryPath,
          id: opts.id,
          downloadURL: opts.downloadURL,
          partPath: opts.partPath,
          expectedBytes: opts.expectedBytes,
          sha256: opts.sha256,
          swarm: resolvedSwarm,
          httpRangeEnd: opts.httpRangeEnd,
          gateTarget: opts.gateTarget,
          hfToken: opts.hfToken,
          hfFirst,
          extraPeers: opts.swarmExtraPeers,
          disableLsd: opts.swarmDisableLsd,
          disableDht: opts.swarmDisableDht,
          swarmGraceMs: opts.swarmGraceMs,
          env: opts.env,
          signal: swarmAbort.signal,
          onProgress: (ev) => {
            latestSwarmDownloaded = ev.downloadedBytes;
            latestSwarmBps = ev.bytesPerSec;
            if (
              (ev.connectedPeers ?? 0) > 0 ||
              (ev.lanPeers ?? 0) > 0 ||
              (ev.swarmBytes ?? 0) > 0
            ) {
              sawSwarmPeer = true;
              if (handoffTimer) clearTimeout(handoffTimer);
            }
            const dl = (opts.aggregateOffsetBytes ?? 0) + ev.downloadedBytes;
            const tot = opts.aggregateTotalBytes ?? ev.totalBytes;
            const rem = Math.max(0, tot - dl);
            const etaSeconds = ev.bytesPerSec > 0 ? Math.ceil(rem / ev.bytesPerSec) : null;
            opts.onProgress({
              variantId: opts.id,
              phase: "downloading",
              downloadedBytes: dl,
              totalBytes: tot,
              bytesPerSec: ev.bytesPerSec,
              etaSeconds,
              verifyPct: 0,
              source: ev.source,
              connectedPeers: ev.connectedPeers,
              lanPeers: ev.lanPeers,
              seeders: ev.seeders,
              swarmBytes: ev.swarmBytes,
              hfBytes: ev.hfBytes,
            });
          },
        });
        return;
      } catch (err) {
        if (opts.signal.aborted) {
          throw err;
        }
        if (handedOffToFastHttp) {
          await cleanupSparseSwarmPart(true);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("piece-0 header gate")) {
            await cleanupSparseSwarmPart(true);
            throw err;
          }
          if (!opts.downloadURL.startsWith("http")) {
            throw err;
          }
          await cleanupSparseSwarmPart(true);
        }
      } finally {
        if (handoffTimer) clearTimeout(handoffTimer);
        if (slowSwarmTimer) clearTimeout(slowSwarmTimer);
        opts.signal.removeEventListener("abort", onParentAbort);
      }
    }
  }

  await streamRangeUrlToPartFile({
    id: opts.id,
    name: opts.name,
    fileName: opts.fileName,
    downloadURL: opts.downloadURL,
    expectedBytes: opts.expectedBytes,
    diskHeadroomBytes: opts.diskHeadroomBytes,
    requiresHFToken: opts.requiresHFToken,
    httpRangeEnd: opts.httpRangeEnd,
    dir: opts.dir,
    partPath: opts.partPath,
    signal: opts.signal,
    ...(opts.aggregateOffsetBytes !== undefined
      ? { aggregateOffsetBytes: opts.aggregateOffsetBytes }
      : {}),
    ...(opts.aggregateTotalBytes !== undefined
      ? { aggregateTotalBytes: opts.aggregateTotalBytes }
      : {}),
    fetchFn: opts.fetchFn,
    freeDiskBytesFn: opts.freeDiskBytesFn,
    hfToken: opts.hfToken,
    maxRetries: opts.maxRetries,
    retryDelayMs: opts.retryDelayMs,
    progressIntervalMs: opts.progressIntervalMs,
    onProgress: (progress) =>
      opts.onProgress({
        ...progress,
        source: "huggingface",
      }),
  });
}

export async function resolveCustomModelVariantTarget(opts: {
  readonly sourcePath: string;
  readonly customVariantId?: string | undefined;
  readonly catalog: readonly PsionicModelVariant[];
  readonly fallbackQwen4Custom: PsionicModelVariant;
  readonly fallbackInklingCustom: PsionicModelVariant;
  readonly getVariantByIdFn: (
    id: string,
    catalog: readonly PsionicModelVariant[],
  ) => PsionicModelVariant | undefined;
}): Promise<PsionicModelVariant> {
  if (opts.customVariantId) {
    const targetCustom =
      opts.getVariantByIdFn(opts.customVariantId, opts.catalog) ??
      (opts.customVariantId === opts.fallbackQwen4Custom.id
        ? opts.fallbackQwen4Custom
        : opts.fallbackInklingCustom);
    const headerErr = await validateGGUFHeader(
      opts.sourcePath,
      false,
      expectedArchitectureForVariant(targetCustom),
    );
    if (headerErr) {
      throw new Error(headerErr);
    }
    return targetCustom;
  }

  const qwen4Err = await validateGGUFHeader(opts.sourcePath, false, "qwen4exp");
  const qwen4VariantInCatalog = opts.getVariantByIdFn(opts.fallbackQwen4Custom.id, opts.catalog);
  if (qwen4Err === null && qwen4VariantInCatalog) {
    return qwen4VariantInCatalog;
  }
  const inklingErr = await validateGGUFHeader(opts.sourcePath, false, "inkling2_loop");
  if (inklingErr) {
    throw new Error(inklingErr);
  }
  return (
    opts.getVariantByIdFn(opts.fallbackInklingCustom.id, opts.catalog) ?? opts.fallbackInklingCustom
  );
}


export async function verifyAndPromoteShardsOnDisk(opts: {
  readonly variant: PsionicModelVariant;
  readonly shards: readonly PsionicModelShard[];
  readonly grandTotalBytes: number;
  readonly shardPartPath: (shard: PsionicModelShard) => string;
  readonly shardWeightsPath: (shard: PsionicModelShard) => string;
  readonly verifyFileSha256Fn: (
    filePath: string,
    expectedSha256: string,
    variantId: string,
    aggregate?: { readonly offsetBytes: number; readonly grandTotalBytes: number },
  ) => Promise<VerifyFileResult>;
}): Promise<Array<{ readonly fileName: string; readonly sha256: string }>> {
  const shardVerifyTargets: Array<{
    readonly shard: PsionicModelShard;
    readonly checkPath: string;
    readonly isPart: boolean;
  }> = [];
  for (const shard of opts.shards) {
    const partPath = opts.shardPartPath(shard);
    const finalPath = opts.shardWeightsPath(shard);
    const hasPart = fs.existsSync(partPath);
    shardVerifyTargets.push({
      shard,
      checkPath: hasPart ? partPath : finalPath,
      isPart: hasPart,
    });
  }

  const firstTarget = shardVerifyTargets[0];
  if (firstTarget) {
    const expectedArch = expectedArchitectureForVariant(opts.variant);
    const headerError = await validateGGUFHeader(firstTarget.checkPath, false, expectedArch);
    if (headerError) {
      await fsp.rm(firstTarget.checkPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
      throw new Error(headerError);
    }
  }

  let verifyOffset = 0;
  const shardDigests: Array<{ readonly fileName: string; readonly sha256: string }> = [];
  for (const item of shardVerifyTargets) {
    const verified = await opts.verifyFileSha256Fn(
      item.checkPath,
      item.shard.sha256,
      opts.variant.id,
      {
        offsetBytes: verifyOffset,
        grandTotalBytes: opts.grandTotalBytes,
      },
    );
    if (!verified.ok) {
      if (item.isPart) {
        await fsp.rm(item.checkPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
      }
      throw new Error(verified.error ?? `Verification failed for ${item.shard.fileName}.`);
    }
    if (item.shard.expectedBytes > 0 && verified.bytes !== item.shard.expectedBytes) {
      if (item.isPart) {
        await fsp.rm(item.checkPath, { force: true }).catch((err) => { recordNonFatalError("sidecars/storeIo", err) });
      }
      throw new Error(
        `Size mismatch for ${item.shard.fileName} (expected ${item.shard.expectedBytes} bytes, got ${verified.bytes} bytes).`,
      );
    }
    verifyOffset += verified.bytes;
    shardDigests.push({ fileName: item.shard.fileName, sha256: verified.sha256 });
  }

  for (const item of shardVerifyTargets) {
    if (item.isPart) {
      await fsp.rename(item.checkPath, opts.shardWeightsPath(item.shard));
    }
  }
  return shardDigests;
}

export async function verifyExistingShardsOnDisk(opts: {
  readonly variant: PsionicModelVariant;
  readonly shards: readonly PsionicModelShard[];
  readonly grandTotalBytes: number;
  readonly shardWeightsPath: (shard: PsionicModelShard) => string;
  readonly verifyFileSha256Fn: (
    filePath: string,
    expectedSha256: string,
    variantId: string,
    aggregate?: { readonly offsetBytes: number; readonly grandTotalBytes: number },
  ) => Promise<VerifyFileResult>;
}): Promise<Array<{ readonly fileName: string; readonly sha256: string }>> {
  const firstPath = opts.shardWeightsPath(opts.shards[0]!);
  const headerErr = await validateGGUFHeader(
    firstPath,
    false,
    expectedArchitectureForVariant(opts.variant),
  );
  if (headerErr) {
    throw new Error(headerErr);
  }
  let offset = 0;
  const shardDigests: Array<{ readonly fileName: string; readonly sha256: string }> = [];
  for (const shard of opts.shards) {
    const sPath = opts.shardWeightsPath(shard);
    const verified = await opts.verifyFileSha256Fn(sPath, shard.sha256, opts.variant.id, {
      offsetBytes: offset,
      grandTotalBytes: opts.grandTotalBytes,
    });
    if (!verified.ok) {
      throw new Error(verified.error ?? `Verification failed for ${shard.fileName}.`);
    }
    if (shard.expectedBytes > 0 && verified.bytes !== shard.expectedBytes) {
      throw new Error(
        `Size mismatch for ${shard.fileName} (expected ${shard.expectedBytes} bytes, got ${verified.bytes} bytes).`,
      );
    }
    offset += verified.bytes;
    shardDigests.push({ fileName: shard.fileName, sha256: verified.sha256 });
  }
  return shardDigests;
}

export function findQwen4RepackCacheFilesOnDisk(
  variant: PsionicModelVariant,
  cacheDir: string,
  manifestSha256?: string | undefined,
): string[] {
  if (resolveVariantModelFamily(variant) !== "qwen4-35b-a3b") return [];
  const prefixes = [variant.sha256, manifestSha256]
    .filter((s): s is string => typeof s === "string" && s.length >= 12)
    .flatMap((s) => [s.toLowerCase(), s.toLowerCase().slice(0, 16)]);
  const allowMagicMatch = variant.repackPreset === true;
  if (prefixes.length === 0 && !allowMagicMatch) return [];

  const hasQ4RepackMagic = (filePath: string): boolean => {
    try {
      const fd = fs.openSync(filePath, "r");
      try {
        const hdr = Buffer.alloc(4);
        const n = fs.readSync(fd, hdr, 0, 4, 0);
        return n === 4 && hdr.readUInt32LE(0) === 0x50523451; // "Q4RP"
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  };

  try {
    return fs
      .readdirSync(cacheDir)
      .filter((entry) => {
        const lower = entry.toLowerCase();
        if (!lower.startsWith("repack-") || !lower.endsWith(".bin")) return false;
        if (prefixes.some((p) => lower.startsWith(`repack-${p}`))) return true;
        return (
          allowMagicMatch &&
          /^repack-[0-9a-f]{16}\.bin$/.test(lower) &&
          hasQ4RepackMagic(path.join(cacheDir, entry))
        );
      })
      .map((entry) => path.join(cacheDir, entry))
      .filter((full) => fs.statSync(full).size > 0)
      .sort();
  } catch {
    return [];
  }
}

/** Atomically writes sidecar store JSON metadata via Effect `FileSystem` + `Path` (#14524). */
export const writeStoreMetadataAtomicEffect = (
  filePath: string,
  metadata: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  writeJsonAtomicEffect(filePath, metadata);

/** Reads & validates sidecar store JSON metadata via Effect `FileSystem` (#14524). */
export const readStoreMetadataEffect = <A, I>(
  filePath: string,
  schema: Schema.Codec<A, I>
): Effect.Effect<Option.Option<A>, PlatformError.PlatformError, FileSystem.FileSystem> =>
  readJsonFileEffect(filePath, schema);

/** Lists cached repack `.bin` files in `cacheDir` via Effect `FileSystem` + `Path` (#14524). */
export const listRepackCacheFilesEffect = (
  cacheDir: string
): Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem;
    const pSvc = yield* Path.Path;
    if (!(yield* fsSvc.exists(cacheDir))) return [];
    const entries = yield* fsSvc.readDirectory(cacheDir);
    return entries
      .filter((e) => e.toLowerCase().startsWith("repack-") && e.toLowerCase().endsWith(".bin"))
      .map((e) => pSvc.join(cacheDir, e))
      .sort();
  });
