// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14359)
/**
 * Bounded zero-tensor GGUF v3 KV metadata header inspector and Hugging Face HTTP `Range`
 * preflight admission helper (`#14359`).
 *
 * Parses GGUF v3 headers without touching tensor payloads, enforces `MAX_ARRAY_DEPTH = 64`,
 * samples large BPE string arrays (`<= 64` items) while skipping remaining length-prefixed
 * entries with zero string allocations, skips fixed-width scalar tails (`> 256` items) in O(1)
 * offset arithmetic, and classifies `chat` vs `vision_projector`, `lora_adapter`, `embedding`,
 * and `reranker` checkpoints.
 */

import { execFile as nodeExecFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import {
  GGUF_HEADER_WASM_BYTE_LENGTH,
  GGUF_HEADER_WASM_SHA256,
  getGgufHeaderWasmBytes,
  scanGgufHeaderWithCoax,
  type GgufKernelScanResult,
  type GgufKernelStatus,
} from "./ggufHeaderKernel.ts";
import { validateHFToken } from "./storeHelpers.ts";

export {
  GGUF_HEADER_WASM_BYTE_LENGTH,
  GGUF_HEADER_WASM_SHA256,
  getGgufHeaderWasmBytes,
  scanGgufHeaderWithCoax,
  type GgufKernelScanResult,
  type GgufKernelStatus,
};

const execFileAsync = promisify(nodeExecFile);

export const GGUF_MAGIC_UINT32_LE = 0x46554747; // "GGUF" in little-endian
export const GGUF_SUPPORTED_VERSION = 3 as const;
export const MAX_ARRAY_DEPTH = 64 as const;
export const MAX_STRING_ARRAY_SAMPLE = 64 as const;
export const MAX_FULL_NUMERIC_ARRAY_LEN = 256 as const;

export const INITIAL_LOCAL_HEADER_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MiB
export const DEFAULT_LOCAL_HEADER_WINDOW_BYTES = 16 * 1024 * 1024; // 16 MiB
export const ESCALATED_LOCAL_HEADER_WINDOW_BYTES = 32 * 1024 * 1024; // 32 MiB

export const INITIAL_HF_RANGE_BYTES = 2 * 1024 * 1024; // 2 MiB (0..2097151)
export const ESCALATED_HF_RANGE_BYTES = 16 * 1024 * 1024; // 16 MiB (0..16777215)
export const DEFAULT_HF_PREFLIGHT_TIMEOUT_MS = 10_000;

const MAX_KEY_BYTES = 65_536;
const MAX_SINGLE_STRING_BYTES = 64 * 1024 * 1024;
const MAX_ARRAY_ELEMENTS = 16_777_216;

export type GgufArtifactKind =
  | "chat"
  | "vision_projector"
  | "lora_adapter"
  | "embedding"
  | "reranker";

export type GgufThinkingMode = "enable_thinking" | "always" | "tags" | "none";

export interface GgufTemplateSignals {
  readonly present: boolean;
  readonly sha256: string | null;
  readonly supportsTools: boolean;
  readonly thinkingMode: GgufThinkingMode;
}

export interface GgufInspection {
  readonly ggufVersion: 3;
  readonly tensorCount: number;
  readonly metadataKvCount: number;
  readonly headerBytesRead: number;
  readonly totalFileBytes: number | null;
  readonly kind: GgufArtifactKind;
  readonly refusalReason: string | null;
  readonly generalName: string | null;
  readonly generalType: string | null;
  readonly architecture: string | null;
  readonly fileType: number | null;
  readonly quantizationLabel: string | null;
  readonly blockCount: number | null;
  readonly embeddingLength: number | null;
  readonly headCount: number | null;
  readonly headCountKv: number | ReadonlyArray<number> | null;
  readonly keyLength: number | null;
  readonly valueLength: number | null;
  readonly slidingWindow: number | null;
  readonly slidingWindowLayerCount: number;
  readonly attentionLayerCount: number;
  readonly recurrentLayerCount: number;
  readonly ssmStateBytesPerSeq: number;
  readonly qsaCompressRatios: ReadonlyArray<number> | null;
  readonly indexerHeadCount: number | null;
  readonly indexerKeyLength: number | null;
  readonly pleEnabled: boolean;
  readonly gpuResidentBytes?: number | null | undefined;
  readonly pleMmapBytes?: number | null | undefined;
  readonly nLayerNextn: number;
  readonly maxContextLength: number | null;
  readonly splitNo: number | null;
  readonly splitCount: number | null;
  readonly templateSignals: GgufTemplateSignals;
}

export type GgufInspectErrorCode =
  | "too_small"
  | "invalid_magic"
  | "unsupported_version"
  | "truncated_header"
  | "array_depth_exceeded"
  | "invalid_value_type"
  | "corrupt_header"
  | "io_error";

export type GgufInspectResult =
  | {
      readonly ok: true;
      readonly inspection: GgufInspection;
    }
  | {
      readonly ok: false;
      readonly errorCode: GgufInspectErrorCode;
      readonly message: string;
    };

export type HfPreflightRefusalCode =
  | "invalid_url"
  | "gated_repo_token_required"
  | "not_found"
  | "http_error"
  | "network_timeout"
  | "invalid_gguf_header"
  | "wrong_artifact_kind"
  | "unsupported_architecture"
  | "insufficient_disk_space";

export type HfGgufPreflightResult =
  | {
      readonly ok: true;
      readonly url: string;
      readonly totalBytes: number | null;
      readonly rangeRequestsUsed: 1 | 2;
      readonly inspection: GgufInspection;
    }
  | {
      readonly ok: false;
      readonly url: string;
      readonly refusalCode: HfPreflightRefusalCode;
      readonly message: string;
      readonly httpStatus?: number | undefined;
      readonly totalBytes?: number | null | undefined;
      readonly freeDiskBytes?: number | undefined;
      readonly requiredDiskBytes?: number | undefined;
      readonly ggufErrorCode?: GgufInspectErrorCode | undefined;
      readonly inspection?: GgufInspection | undefined;
    };

/**
 * Full upstream `llama_ftype` (`general.file_type`) lookup table `0..38`.
 */
export const LLAMA_FILE_TYPE_LABELS: Readonly<Record<number, string>> = {
  0: "F32",
  1: "F16",
  2: "Q4_0",
  3: "Q4_1",
  4: "Q4_1_SOME_F16",
  5: "Q4_2",
  6: "Q4_3",
  7: "Q8_0",
  8: "Q5_0",
  9: "Q5_1",
  10: "Q2_K",
  11: "Q3_K_S",
  12: "Q3_K_M",
  13: "Q3_K_L",
  14: "Q4_K_S",
  15: "Q4_K_M",
  16: "Q5_K_S",
  17: "Q5_K_M",
  18: "Q6_K",
  19: "IQ2_XXS",
  20: "IQ2_XS",
  21: "Q2_K_S",
  22: "IQ3_XS",
  23: "IQ3_XXS",
  24: "IQ1_S",
  25: "IQ4_NL",
  26: "IQ3_S",
  27: "IQ3_M",
  28: "IQ2_S",
  29: "IQ2_M",
  30: "IQ4_XS",
  31: "IQ1_M",
  32: "BF16",
  33: "Q4_0_4_4",
  34: "Q4_0_4_8",
  35: "Q4_0_8_8",
  36: "TQ1_0",
  37: "TQ2_0",
  38: "MXFP4_MOE",
};

export function resolveLlamaFileTypeLabel(fileType: number | null | undefined): string | null {
  if (typeof fileType !== "number" || !Number.isInteger(fileType) || fileType < 0) {
    return null;
  }
  return LLAMA_FILE_TYPE_LABELS[fileType] ?? `FTYPE_${fileType}`;
}

export function describeNonChatArtifactRefusal(
  kind: GgufArtifactKind,
  architecture: string | null,
): string | null {
  const archSuffix = architecture ? ` (architecture '${architecture}')` : "";
  switch (kind) {
    case "chat":
      return null;
    case "vision_projector":
      return `This GGUF is a multimodal vision projector (mmproj)${archSuffix}, not a standalone chat model. Attach it in the Vision Companion slot instead.`;
    case "lora_adapter":
      return `This GGUF is a LoRA adapter overlay${archSuffix}, not a base chat checkpoint. Attach it in the Adapter Overlay slot alongside a compatible base model.`;
    case "embedding":
      return `This GGUF is a non-causal embedding model${archSuffix} and cannot run interactive chat completions.`;
    case "reranker":
      return `This GGUF is a cross-encoder reranker model${archSuffix} and cannot run interactive chat completions.`;
  }
}

const FIXED_SCALAR_BYTE_WIDTH: Readonly<Record<number, number>> = {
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

type ParsedKvValue =
  | number
  | boolean
  | string
  | ReadonlyArray<unknown>
  | {
      readonly kind: "sampled_array";
      readonly elemType: number;
      readonly totalLength: number;
      readonly sample: ReadonlyArray<unknown>;
    };

class ParseAbort {
  readonly errorCode: GgufInspectErrorCode;
  readonly message: string;
  constructor(errorCode: GgufInspectErrorCode, message: string) {
    this.errorCode = errorCode;
    this.message = message;
  }
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function readBoundedUint64(dv: DataView, offset: number, maxAllowed: number, label: string): number {
  if (offset + 8 > dv.byteLength) {
    throw new ParseAbort(
      "truncated_header",
      `GGUF_TRUNCATED_HEADER: unexpected end of buffer reading ${label} at byte ${offset}.`,
    );
  }
  const raw = dv.getBigUint64(offset, true);
  if (raw > BigInt(Number.MAX_SAFE_INTEGER) || Number(raw) > maxAllowed) {
    throw new ParseAbort(
      "corrupt_header",
      `Corrupt GGUF header: ${label} (${raw.toString()}) exceeds safety bound ${maxAllowed}.`,
    );
  }
  return Number(raw);
}

export function extractTemplateSignals(chatTemplate: string | null | undefined): GgufTemplateSignals {
  if (typeof chatTemplate !== "string" || chatTemplate.length === 0) {
    return {
      present: false,
      sha256: null,
      supportsTools: false,
      thinkingMode: "none",
    };
  }
  const sha256 = crypto.createHash("sha256").update(chatTemplate, "utf8").digest("hex");
  const supportsTools =
    chatTemplate.includes("<tool_call>") ||
    chatTemplate.includes("<atem:function_calls>") ||
    chatTemplate.includes("tool_calls") ||
    /\btools\b/.test(chatTemplate);

  let thinkingMode: GgufThinkingMode = "none";
  if (
    chatTemplate.includes("enable_thinking") ||
    (chatTemplate.includes("Reasoning strength:") && chatTemplate.includes("reasoning_effort"))
  ) {
    thinkingMode = "enable_thinking";
  } else if (chatTemplate.includes("Reasoning strength:") || chatTemplate.includes("to=self")) {
    thinkingMode = "always";
  } else if (chatTemplate.includes("<think>") || chatTemplate.includes("<|thought|>")) {
    const unconditionalPromptThink =
      /add_generation_prompt[\s\S]{0,400}(?:<think>|<\|thought\|>)/.test(chatTemplate) ||
      /generation_prompt[\s\S]{0,240}(?:<think>|<\|thought\|>)/.test(chatTemplate);
    thinkingMode = unconditionalPromptThink ? "always" : "tags";
  }

  return {
    present: true,
    sha256,
    supportsTools,
    thinkingMode,
  };
}

function parseShardSplitFromPath(filePath: string | undefined): {
  readonly splitNo: number | null;
  readonly splitCount: number | null;
} {
  if (!filePath) return { splitNo: null, splitCount: null };
  const base = path.basename(filePath);
  const match = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(base);
  if (!match) return { splitNo: null, splitCount: null };
  const oneBased = Number.parseInt(match[1] ?? "", 10);
  const count = Number.parseInt(match[2] ?? "", 10);
  if (!Number.isFinite(oneBased) || !Number.isFinite(count) || oneBased < 1 || count < 1) {
    return { splitNo: null, splitCount: null };
  }
  return {
    splitNo: oneBased - 1,
    splitCount: count,
  };
}

function asFiniteNumber(val: ParsedKvValue | undefined): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function asNumericArray(val: ParsedKvValue | undefined): ReadonlyArray<number> | null {
  if (!Array.isArray(val)) return null;
  const out: number[] = [];
  for (const item of val) {
    if (typeof item !== "number" || !Number.isFinite(item)) return null;
    out.push(item);
  }
  return out;
}

function asBooleanArray(val: ParsedKvValue | undefined): ReadonlyArray<boolean> | null {
  if (!Array.isArray(val)) return null;
  const out: boolean[] = [];
  for (const item of val) {
    if (typeof item !== "boolean") return null;
    out.push(item);
  }
  return out;
}

/**
 * Pure zero-dependency GGUF v3 metadata header parser.
 */
export function parseGgufHeaderBytes(
  buf: Uint8Array,
  opts?: { readonly totalFileBytes?: number | undefined; readonly path?: string | undefined },
): GgufInspectResult {
  const label = opts?.path ? path.basename(opts.path) : "buffer";
  const kernelScan = scanGgufHeaderWithCoax(buf, { totalFileBytes: opts?.totalFileBytes });
  if (!kernelScan.ok) {
    const errorCode: GgufInspectErrorCode = kernelScan.inspectErrorCode ?? "corrupt_header";
    let message: string;
    switch (errorCode) {
      case "too_small":
        message = `${label} is too small (${buf.byteLength} bytes; expected at least 24-byte GGUF v3 header).`;
        break;
      case "invalid_magic":
        message = `${label} is not a valid GGUF file (bad magic header).`;
        break;
      case "unsupported_version":
        message = `${label} uses unsupported GGUF version v${kernelScan.version} (expected GGUF v3).`;
        break;
      case "array_depth_exceeded":
        message = `GGUF array nesting depth exceeded MAX_ARRAY_DEPTH (${MAX_ARRAY_DEPTH}).`;
        break;
      case "invalid_value_type":
        message = `Unsupported GGUF metadata value_type in ${label}.`;
        break;
      case "truncated_header":
        message = `GGUF_TRUNCATED_HEADER: unexpected end of header window (${buf.byteLength} bytes) in ${label}.`;
        break;
      default:
        message = `Corrupt GGUF header in ${label}.`;
        break;
    }
    return {
      ok: false,
      errorCode,
      message,
    };
  }

  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  try {
    const tensorCount = kernelScan.tensorCount;
    const metadataKvCount = kernelScan.metadataKvCount;
    const architecture = kernelScan.architecture;
    const generalName = kernelScan.generalName;
    const generalType = kernelScan.generalType;
    const archPrefix = architecture ?? "";
    const archDotPrefix = archPrefix ? `${archPrefix}.` : "";
    let offset = 24;

    const readScalar = (valueType: number): number | boolean => {
      const width = FIXED_SCALAR_BYTE_WIDTH[valueType];
      if (width === undefined) {
        throw new ParseAbort(
          "invalid_value_type",
          `Unsupported GGUF metadata value_type ${valueType} at byte ${offset}.`,
        );
      }
      if (offset + width > dv.byteLength) {
        throw new ParseAbort(
          "truncated_header",
          `GGUF_TRUNCATED_HEADER: unexpected end of buffer reading scalar type ${valueType} at byte ${offset}.`,
        );
      }
      let out: number | boolean;
      switch (valueType) {
        case 0:
          out = dv.getUint8(offset);
          break;
        case 1:
          out = dv.getInt8(offset);
          break;
        case 2:
          out = dv.getUint16(offset, true);
          break;
        case 3:
          out = dv.getInt16(offset, true);
          break;
        case 4:
          out = dv.getUint32(offset, true);
          break;
        case 5:
          out = dv.getInt32(offset, true);
          break;
        case 6:
          out = dv.getFloat32(offset, true);
          break;
        case 7: {
          const byteVal = dv.getUint8(offset);
          if (byteVal !== 0 && byteVal !== 1) {
            throw new ParseAbort(
              "corrupt_header",
              `Invalid GGUF bool byte ${byteVal} at byte ${offset}.`,
            );
          }
          out = byteVal === 1;
          break;
        }
        case 10:
          out = Number(dv.getBigUint64(offset, true));
          break;
        case 11:
          out = Number(dv.getBigInt64(offset, true));
          break;
        case 12:
          out = dv.getFloat64(offset, true);
          break;
        default:
          throw new ParseAbort(
            "invalid_value_type",
            `Unsupported GGUF scalar type ${valueType} at byte ${offset}.`,
          );
      }
      offset += width;
      return out;
    };

    const readString = (decodeText: boolean): string => {
      const strBytes = readBoundedUint64(dv, offset, MAX_SINGLE_STRING_BYTES, "string_length");
      offset += 8;
      if (offset + strBytes > dv.byteLength) {
        throw new ParseAbort(
          "truncated_header",
          `GGUF_TRUNCATED_HEADER: string of ${strBytes} bytes truncated at byte ${offset} (buffer ${dv.byteLength}).`,
        );
      }
      const out = decodeText
        ? utf8Decoder.decode(buf.subarray(offset, offset + strBytes))
        : "";
      offset += strBytes;
      return out;
    };

    const readValue = (valueType: number, depth: number): ParsedKvValue => {
      if (valueType === 8) {
        return readString(true);
      }
      if (valueType === 9) {
        const nextDepth = depth + 1;
        if (nextDepth > MAX_ARRAY_DEPTH) {
          throw new ParseAbort(
            "array_depth_exceeded",
            `GGUF array nesting depth exceeded MAX_ARRAY_DEPTH (${MAX_ARRAY_DEPTH}).`,
          );
        }
        if (offset + 12 > dv.byteLength) {
          throw new ParseAbort(
            "truncated_header",
            `GGUF_TRUNCATED_HEADER: truncated array header at byte ${offset}.`,
          );
        }
        const elemType = dv.getUint32(offset, true);
        offset += 4;
        const count = readBoundedUint64(dv, offset, MAX_ARRAY_ELEMENTS, "array_count");
        offset += 8;

        const elemWidth = FIXED_SCALAR_BYTE_WIDTH[elemType];
        if (elemWidth !== undefined) {
          const totalByteSpan = count * elemWidth;
          if (!Number.isSafeInteger(totalByteSpan) || offset + totalByteSpan > dv.byteLength) {
            throw new ParseAbort(
              "truncated_header",
              `GGUF_TRUNCATED_HEADER: fixed-width array (${count} x ${elemWidth}B) exceeds header buffer at byte ${offset}.`,
            );
          }
          if (count <= MAX_FULL_NUMERIC_ARRAY_LEN) {
            const full: Array<number | boolean> = new Array(count);
            for (let i = 0; i < count; i += 1) {
              full[i] = readScalar(elemType);
            }
            return full;
          }
          // Sample up to 64 elements and skip the remaining fixed-width tail in O(1) arithmetic.
          const arrayEndOffset = offset + totalByteSpan;
          const sampleCount = Math.min(count, MAX_STRING_ARRAY_SAMPLE);
          const sample: Array<number | boolean> = new Array(sampleCount);
          for (let i = 0; i < sampleCount; i += 1) {
            sample[i] = readScalar(elemType);
          }
          offset = arrayEndOffset;
          return {
            kind: "sampled_array",
            elemType,
            totalLength: count,
            sample,
          };
        }

        if (elemType === 8) {
          if (count <= MAX_STRING_ARRAY_SAMPLE) {
            const strings: string[] = new Array(count);
            for (let i = 0; i < count; i += 1) {
              strings[i] = readString(true);
            }
            return strings;
          }
          const sample: string[] = new Array(MAX_STRING_ARRAY_SAMPLE);
          for (let i = 0; i < count; i += 1) {
            if (i < MAX_STRING_ARRAY_SAMPLE) {
              sample[i] = readString(true);
            } else {
              readString(false);
            }
          }
          return {
            kind: "sampled_array",
            elemType: 8,
            totalLength: count,
            sample,
          };
        }

        if (elemType === 9) {
          const nested: unknown[] = [];
          for (let i = 0; i < count; i += 1) {
            const val = readValue(9, nextDepth);
            if (i < MAX_STRING_ARRAY_SAMPLE) {
              nested.push(val);
            }
          }
          return count <= MAX_STRING_ARRAY_SAMPLE
            ? nested
            : {
                kind: "sampled_array",
                elemType: 9,
                totalLength: count,
                sample: nested,
              };
        }

        throw new ParseAbort(
          "invalid_value_type",
          `Unsupported GGUF array element type ${elemType} at byte ${offset}.`,
        );
      }

      return readScalar(valueType);
    };

    const skipValue = (valueType: number, depth: number): void => {
      if (valueType === 8) {
        readString(false);
        return;
      }
      if (valueType === 9) {
        const nextDepth = depth + 1;
        if (nextDepth > MAX_ARRAY_DEPTH) {
          throw new ParseAbort(
            "array_depth_exceeded",
            `GGUF array nesting depth exceeded MAX_ARRAY_DEPTH (${MAX_ARRAY_DEPTH}).`,
          );
        }
        const elemType = dv.getUint32(offset, true);
        offset += 4;
        const count = readBoundedUint64(dv, offset, MAX_ARRAY_ELEMENTS, "array_count");
        offset += 8;
        const elemWidth = FIXED_SCALAR_BYTE_WIDTH[elemType];
        if (elemWidth !== undefined) {
          offset += count * elemWidth;
          return;
        }
        if (elemType === 8) {
          for (let i = 0; i < count; i += 1) {
            readString(false);
          }
          return;
        }
        if (elemType === 9) {
          for (let i = 0; i < count; i += 1) {
            skipValue(9, nextDepth);
          }
          return;
        }
        throw new ParseAbort(
          "invalid_value_type",
          `Unsupported GGUF array element type ${elemType} at byte ${offset}.`,
        );
      }
      const width = FIXED_SCALAR_BYTE_WIDTH[valueType];
      if (width === undefined) {
        throw new ParseAbort(
          "invalid_value_type",
          `Unsupported GGUF metadata value_type ${valueType} at byte ${offset}.`,
        );
      }
      offset += width;
    };

    const kv = new Map<string, ParsedKvValue>();
    for (let i = 0; i < metadataKvCount; i += 1) {
      const keyBytes = readBoundedUint64(dv, offset, MAX_KEY_BYTES, "kv_key_length");
      offset += 8;
      if (offset + keyBytes + 4 > dv.byteLength) {
        throw new ParseAbort(
          "truncated_header",
          `GGUF_TRUNCATED_HEADER: KV entry ${i}/${metadataKvCount} truncated at byte ${offset}.`,
        );
      }
      const key = utf8Decoder.decode(buf.subarray(offset, offset + keyBytes));
      offset += keyBytes;
      const valueType = dv.getUint32(offset, true);
      offset += 4;
      const shouldRetainValue =
        (archDotPrefix.length > 0 && key.startsWith(archDotPrefix)) ||
        key.startsWith("clip.vision.") ||
        key === "general.file_type" ||
        key === "split.no" ||
        key === "split.count";
      if (shouldRetainValue) {
        kv.set(key, readValue(valueType, 0));
      } else {
        skipValue(valueType, 0);
      }
    }

    const fileType = kernelScan.fileType ?? asFiniteNumber(kv.get("general.file_type"));
    const kind = kernelScan.kind;
    const refusalReason = describeNonChatArtifactRefusal(kind, architecture);

    const quantizationLabel =
      resolveLlamaFileTypeLabel(fileType) ?? (kind === "lora_adapter" ? "LORA" : null);

    const archKey = (suffix: string): ParsedKvValue | undefined =>
      archPrefix ? kv.get(`${archPrefix}.${suffix}`) : undefined;

    const blockCount =
      asFiniteNumber(archKey("block_count")) ??
      (archPrefix === "clip" ? asFiniteNumber(kv.get("clip.vision.block_count")) : null);
    const embeddingLength =
      asFiniteNumber(archKey("embedding_length")) ??
      (archPrefix === "clip" ? asFiniteNumber(kv.get("clip.vision.embedding_length")) : null);

    const rawHeadCount =
      archKey("attention.head_count") ??
      (archPrefix === "clip" ? kv.get("clip.vision.attention.head_count") : undefined);
    const headCountArr = asNumericArray(rawHeadCount);
    const headCount =
      asFiniteNumber(rawHeadCount) ??
      (headCountArr && headCountArr.length > 0 ? Math.max(...headCountArr) : null);

    const rawHeadCountKv = archKey("attention.head_count_kv");
    const headCountKvArr = asNumericArray(rawHeadCountKv);
    const headCountKvScalar = asFiniteNumber(rawHeadCountKv);
    const headCountKv: number | ReadonlyArray<number> | null =
      headCountKvArr ?? headCountKvScalar ?? null;

    const defaultHeadDim =
      embeddingLength !== null && headCount !== null && headCount > 0
        ? Math.floor(embeddingLength / headCount)
        : null;
    const keyLength = asFiniteNumber(archKey("attention.key_length")) ?? defaultHeadDim;
    const valueLength = asFiniteNumber(archKey("attention.value_length")) ?? keyLength;

    const slidingWindow = asFiniteNumber(archKey("attention.sliding_window"));
    const slidingWindowPattern = asBooleanArray(archKey("attention.sliding_window_pattern"));

    const recurrentFlags = asBooleanArray(archKey("attention.recurrent_layers"));
    const fullAttentionInterval = asFiniteNumber(archKey("full_attention_interval"));
    const ssmInnerSize = asFiniteNumber(archKey("ssm.inner_size"));
    const ssmStateSize = asFiniteNumber(archKey("ssm.state_size"));
    const ssmGroupCount = asFiniteNumber(archKey("ssm.group_count"));
    const ssmConvKernel = asFiniteNumber(archKey("ssm.conv_kernel")) ?? 0;
    const hasSsmMetadata = ssmInnerSize !== null && ssmStateSize !== null;

    let attentionLayerCount = 0;
    let recurrentLayerCount = 0;

    if (recurrentFlags && recurrentFlags.length > 0) {
      for (const isRecurrent of recurrentFlags) {
        if (isRecurrent) recurrentLayerCount += 1;
        else attentionLayerCount += 1;
      }
    } else if (headCountKvArr && headCountKvArr.length > 0) {
      for (const kvHeads of headCountKvArr) {
        if (kvHeads > 0) attentionLayerCount += 1;
        else if (hasSsmMetadata) recurrentLayerCount += 1;
      }
    } else if (
      blockCount !== null &&
      blockCount > 0 &&
      fullAttentionInterval !== null &&
      fullAttentionInterval > 1 &&
      hasSsmMetadata
    ) {
      attentionLayerCount = Math.floor(blockCount / fullAttentionInterval);
      recurrentLayerCount = Math.max(0, blockCount - attentionLayerCount);
    } else if (blockCount !== null && blockCount > 0 && kind === "chat") {
      attentionLayerCount = blockCount;
      recurrentLayerCount = 0;
    }

    let slidingWindowLayerCount = 0;
    if (slidingWindow !== null && slidingWindow > 0) {
      if (slidingWindowPattern && slidingWindowPattern.length > 0) {
        for (const isSwa of slidingWindowPattern) {
          if (isSwa) slidingWindowLayerCount += 1;
        }
      } else {
        slidingWindowLayerCount = attentionLayerCount;
      }
    }

    const explicitSsmBytes = asFiniteNumber(archKey("ssm.state_bytes_per_seq"));
    let ssmStateBytesPerSeq = 0;
    if (explicitSsmBytes !== null && explicitSsmBytes >= 0) {
      ssmStateBytesPerSeq = explicitSsmBytes;
    } else if (
      recurrentLayerCount > 0 &&
      ssmInnerSize !== null &&
      ssmInnerSize > 0 &&
      ssmStateSize !== null &&
      ssmStateSize > 0
    ) {
      const convChannels =
        ssmGroupCount !== null && ssmGroupCount > 0
          ? ssmInnerSize + 2 * ssmGroupCount * ssmStateSize
          : ssmInnerSize;
      const floatsPerLayer = ssmInnerSize * ssmStateSize + convChannels * Math.max(0, ssmConvKernel);
      ssmStateBytesPerSeq = recurrentLayerCount * floatsPerLayer * 4;
    }

    const qsaCompressRatios = asNumericArray(archKey("attention.compress_ratios"));
    const indexerHeadCount = asFiniteNumber(archKey("attention.indexer.head_count"));
    const indexerKeyLength = asFiniteNumber(archKey("attention.indexer.key_length"));

    const pleLayers = asNumericArray(archKey("ple.layers"));
    const plePerLayerDim = asFiniteNumber(archKey("embedding_length_per_layer_input"));
    let hasAnyPleKey = false;
    if (archPrefix) {
      for (const k of kv.keys()) {
        if (k.startsWith(`${archPrefix}.ple.`)) {
          hasAnyPleKey = true;
          break;
        }
      }
    }
    const pleEnabled =
      Boolean(pleLayers && pleLayers.length > 0) ||
      Boolean(plePerLayerDim !== null && plePerLayerDim > 0) ||
      hasAnyPleKey;

    const nLayerNextn =
      asFiniteNumber(archKey("nextn_predict_layers")) ??
      asFiniteNumber(archKey("n_layer_nextn")) ??
      0;

    const maxContextLength = asFiniteNumber(archKey("context_length"));

    const pathSplit = parseShardSplitFromPath(opts?.path);
    const splitNo = asFiniteNumber(kv.get("split.no")) ?? pathSplit.splitNo;
    const splitCount = asFiniteNumber(kv.get("split.count")) ?? pathSplit.splitCount;

    const chatTemplateRaw = kernelScan.chatTemplate;
    const templateSignals = extractTemplateSignals(chatTemplateRaw);

    return {
      ok: true,
      inspection: {
        ggufVersion: 3,
        tensorCount,
        metadataKvCount,
        headerBytesRead: kernelScan.headerBytesConsumed,
        totalFileBytes: opts?.totalFileBytes ?? null,
        kind,
        refusalReason,
        generalName,
        generalType,
        architecture,
        fileType,
        quantizationLabel,
        blockCount,
        embeddingLength,
        headCount,
        headCountKv,
        keyLength,
        valueLength,
        slidingWindow,
        slidingWindowLayerCount,
        attentionLayerCount,
        recurrentLayerCount,
        ssmStateBytesPerSeq,
        qsaCompressRatios,
        indexerHeadCount,
        indexerKeyLength,
        pleEnabled,
        nLayerNextn,
        maxContextLength,
        splitNo,
        splitCount,
        templateSignals,
      },
    };
  } catch (err) {
    if (err instanceof ParseAbort) {
      return {
        ok: false,
        errorCode: err.errorCode,
        message: err.message,
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: "corrupt_header",
      message: `Failed to parse GGUF header in ${label}: ${msg}`,
    };
  }
}

async function readPrefixFromHandle(
  fh: fsp.FileHandle,
  byteCount: number,
): Promise<Uint8Array> {
  const buf = Buffer.allocUnsafe(byteCount);
  let totalRead = 0;
  while (totalRead < byteCount) {
    const { bytesRead } = await fh.read(buf, totalRead, byteCount - totalRead, totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return buf.subarray(0, totalRead);
}

/**
 * Inspects a local `.gguf` file on disk without reading tensor payloads:
 * reads an initial `2 MiB` window first, escalating once up to `maxHeaderBytes`
 * (default `32 MiB`; `16 MiB`+ easily covers 248K-vocab BPE tables) on `truncated_header`.
 */
export async function inspectLocalGgufFile(
  filePath: string,
  opts?: { readonly maxHeaderBytes?: number | undefined },
): Promise<GgufInspectResult> {
  const escalatedMax = Math.max(
    64,
    Math.floor(opts?.maxHeaderBytes ?? ESCALATED_LOCAL_HEADER_WINDOW_BYTES),
  );
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(filePath, "r");
    const stat = await fh.stat();
    const totalSize = stat.size;
    const firstWindow = Math.min(INITIAL_LOCAL_HEADER_WINDOW_BYTES, escalatedMax, totalSize);
    const firstBytes = await readPrefixFromHandle(fh, firstWindow);
    const firstParsed = parseGgufHeaderBytes(firstBytes, {
      totalFileBytes: totalSize,
      path: filePath,
    });

    if (
      !firstParsed.ok &&
      firstParsed.errorCode === "truncated_header" &&
      totalSize > firstWindow &&
      escalatedMax > firstWindow
    ) {
      const secondWindow = Math.min(escalatedMax, totalSize);
      const secondBytes = await readPrefixFromHandle(fh, secondWindow);
      return parseGgufHeaderBytes(secondBytes, {
        totalFileBytes: totalSize,
        path: filePath,
      });
    }

    return firstParsed;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: "io_error",
      message: `Could not read GGUF file ${path.basename(filePath)}: ${message}`,
    };
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

export const inspectLocalGgufFileEffect = (
  filePath: string,
  opts?: { readonly maxHeaderBytes?: number | undefined },
): Effect.Effect<GgufInspectResult> => Effect.promise(() => inspectLocalGgufFile(filePath, opts));

function parseContentRangeTotalBytes(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const match = /^bytes\s+\d+-\d+\/(\d+|\*)/i.exec(headerVal.trim());
  if (!match || match[1] === "*") return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function readBoundedResponseBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab, 0, Math.min(ab.byteLength, maxBytes));
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let collected = 0;
  try {
    while (collected < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const needed = maxBytes - collected;
      if (value.byteLength <= needed) {
        chunks.push(value);
        collected += value.byteLength;
      } else {
        chunks.push(value.subarray(0, needed));
        collected += needed;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(collected);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export interface HfGgufPreflightOptions {
  readonly hfToken?: string | null | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly freeDiskBytes?: number | undefined;
  readonly diskHeadroomBytes?: number | undefined;
  readonly supportedArchitectures?: ReadonlyArray<string> | undefined;
  readonly timeoutMs?: number | undefined;
}

/**
 * Performs a bounded HTTP `Range` preflight against a Hugging Face GGUF URL (`0..2 MiB`,
 * escalating once to `0..16 MiB` if the metadata block exceeds 2 MiB) prior to downloading weights.
 */
export async function preflightHuggingFaceGguf(
  url: string,
  opts?: HfGgufPreflightOptions,
): Promise<HfGgufPreflightResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url.trim());
    if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
      return {
        ok: false,
        url,
        refusalCode: "invalid_url",
        message: "Hugging Face GGUF URL must use https:// (or http:// for local mirrors).",
      };
    }
  } catch {
    return {
      ok: false,
      url,
      refusalCode: "invalid_url",
      message: "Invalid GGUF URL.",
    };
  }

  let authHeader: string | null = null;
  if (typeof opts?.hfToken === "string" && opts.hfToken.trim().length > 0) {
    try {
      const cleanToken = validateHFToken(opts.hfToken);
      authHeader = `Bearer ${cleanToken}`;
    } catch (err) {
      return {
        ok: false,
        url,
        refusalCode: "gated_repo_token_required",
        message: err instanceof Error ? err.message : "Invalid Hugging Face access token.",
      };
    }
  }

  const fetchImpl = opts?.fetchFn ?? fetch;
  const timeoutMs = Math.max(250, opts?.timeoutMs ?? DEFAULT_HF_PREFLIGHT_TIMEOUT_MS);
  const startedAt = performance.now();

  const fetchRangePrefix = async (
    rangeByteCount: number,
  ): Promise<
    | {
        readonly ok: true;
        readonly bytes: Uint8Array;
        readonly totalBytes: number | null;
        readonly status: number;
      }
    | HfGgufPreflightResult
  > => {
    const elapsed = performance.now() - startedAt;
    const remainingMs = Math.max(100, timeoutMs - elapsed);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const headers: Record<string, string> = {
        Range: `bytes=0-${rangeByteCount - 1}`,
        "Accept-Encoding": "identity",
      };
      if (authHeader) {
        headers["Authorization"] = authHeader;
      }
      const res = await fetchImpl(parsedUrl.toString(), {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          url,
          refusalCode: "gated_repo_token_required",
          httpStatus: res.status,
          message:
            "This Hugging Face repository is gated or private (HTTP " +
            `${res.status}). Configure a valid Hugging Face read token to download this model.`,
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          url,
          refusalCode: "not_found",
          httpStatus: 404,
          message: "GGUF file not found at the specified URL (HTTP 404).",
        };
      }
      if (res.status !== 206 && res.status !== 200) {
        return {
          ok: false,
          url,
          refusalCode: "http_error",
          httpStatus: res.status,
          message: `Preflight HTTP request failed with status ${res.status}.`,
        };
      }

      const contentRangeTotal = parseContentRangeTotalBytes(res.headers.get("content-range"));
      const linkedSizeRaw = res.headers.get("x-linked-size");
      const linkedSize =
        linkedSizeRaw && /^\d+$/.test(linkedSizeRaw.trim())
          ? Number.parseInt(linkedSizeRaw.trim(), 10)
          : null;
      const contentLenRaw = res.headers.get("content-length");
      const fullBodyLen =
        res.status === 200 && contentLenRaw && /^\d+$/.test(contentLenRaw.trim())
          ? Number.parseInt(contentLenRaw.trim(), 10)
          : null;
      const totalBytes = contentRangeTotal ?? linkedSize ?? fullBodyLen;

      const bytes = await readBoundedResponseBytes(res, rangeByteCount);
      return {
        ok: true,
        bytes,
        totalBytes,
        status: res.status,
      };
    } catch (err) {
      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message)));
      if (isAbort) {
        return {
          ok: false,
          url,
          refusalCode: "network_timeout",
          message: `Hugging Face preflight timed out after ${timeoutMs} ms.`,
        };
      }
      return {
        ok: false,
        url,
        refusalCode: "http_error",
        message: `Preflight network error: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const firstFetch = await fetchRangePrefix(INITIAL_HF_RANGE_BYTES);
  if (!("bytes" in firstFetch)) {
    return firstFetch;
  }

  let rangeRequestsUsed: 1 | 2 = 1;
  let totalBytes = firstFetch.totalBytes;
  let lastHttpStatus = firstFetch.status;
  let parsed = parseGgufHeaderBytes(firstFetch.bytes, {
    totalFileBytes: totalBytes ?? undefined,
    path: parsedUrl.pathname,
  });

  if (
    !parsed.ok &&
    parsed.errorCode === "truncated_header" &&
    (totalBytes === null || totalBytes > firstFetch.bytes.byteLength)
  ) {
    const secondFetch = await fetchRangePrefix(ESCALATED_HF_RANGE_BYTES);
    if (!("bytes" in secondFetch)) {
      return secondFetch;
    }
    rangeRequestsUsed = 2;
    totalBytes = secondFetch.totalBytes ?? totalBytes;
    lastHttpStatus = secondFetch.status;
    parsed = parseGgufHeaderBytes(secondFetch.bytes, {
      totalFileBytes: totalBytes ?? undefined,
      path: parsedUrl.pathname,
    });
  }

  if (!parsed.ok) {
    return {
      ok: false,
      url,
      refusalCode: "invalid_gguf_header",
      httpStatus: lastHttpStatus,
      totalBytes,
      ggufErrorCode: parsed.errorCode,
      message: parsed.message,
    };
  }

  const inspection = parsed.inspection;
  if (inspection.kind !== "chat") {
    return {
      ok: false,
      url,
      refusalCode: "wrong_artifact_kind",
      httpStatus: lastHttpStatus,
      totalBytes,
      inspection,
      message:
        inspection.refusalReason ??
        `Expected a causal chat GGUF model, but found '${inspection.kind}'.`,
    };
  }

  if (opts?.supportedArchitectures && opts.supportedArchitectures.length > 0) {
    const allowed = new Set(opts.supportedArchitectures.map((a) => a.toLowerCase()));
    const archLower = inspection.architecture?.toLowerCase() ?? "";
    if (!archLower || !allowed.has(archLower)) {
      return {
        ok: false,
        url,
        refusalCode: "unsupported_architecture",
        httpStatus: lastHttpStatus,
        totalBytes,
        inspection,
        message: `Architecture '${inspection.architecture ?? "unknown"}' is not supported by this Psionic runtime (supported: ${opts.supportedArchitectures.join(", ")}).`,
      };
    }
  }

  if (typeof opts?.freeDiskBytes === "number" && totalBytes !== null) {
    const headroomBytes = Math.max(0, opts.diskHeadroomBytes ?? 0);
    const requiredDiskBytes = totalBytes + headroomBytes;
    if (opts.freeDiskBytes < requiredDiskBytes) {
      const freeGiB = (opts.freeDiskBytes / 1024 ** 3).toFixed(2);
      const reqGiB = (requiredDiskBytes / 1024 ** 3).toFixed(2);
      return {
        ok: false,
        url,
        refusalCode: "insufficient_disk_space",
        httpStatus: lastHttpStatus,
        totalBytes,
        freeDiskBytes: opts.freeDiskBytes,
        requiredDiskBytes,
        inspection,
        message: `Insufficient free disk space: need ${reqGiB} GiB (weights + headroom), only ${freeGiB} GiB available.`,
      };
    }
  }

  return {
    ok: true,
    url,
    totalBytes,
    rangeRequestsUsed,
    inspection,
  };
}

export const preflightHuggingFaceGgufEffect = (
  url: string,
  opts?: HfGgufPreflightOptions,
): Effect.Effect<HfGgufPreflightResult> =>
  Effect.promise(() => preflightHuggingFaceGguf(url, opts));

/**
 * Normalizes JSON output from `psionic-qwen4-serve --inspect-gguf <file>` into `GgufInspectResult`.
 */
export function parseSidecarInspectGgufJson(
  stdout: string,
  opts?: { readonly path?: string | undefined },
): GgufInspectResult {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return {
      ok: false,
      errorCode: "corrupt_header",
      message: "psionic-qwen4-serve --inspect-gguf returned invalid JSON.",
    };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      errorCode: "corrupt_header",
      message: "psionic-qwen4-serve --inspect-gguf returned non-object JSON.",
    };
  }

  const rec = raw as Record<string, unknown>;
  if (rec["ok"] === false) {
    const rawCode = typeof rec["error_code"] === "string" ? rec["error_code"] : "";
    const codeMap: Readonly<Record<string, GgufInspectErrorCode>> = {
      too_small: "too_small",
      invalid_magic: "invalid_magic",
      unsupported_version: "unsupported_version",
      truncated_header: "truncated_header",
      array_depth_exceeded: "array_depth_exceeded",
      invalid_value_type: "invalid_value_type",
      io_error: "io_error",
    };
    return {
      ok: false,
      errorCode: codeMap[rawCode] ?? "corrupt_header",
      message:
        typeof rec["error"] === "string" && rec["error"].length > 0
          ? rec["error"]
          : "Sidecar GGUF inspection failed.",
    };
  }

  const rawKind = typeof rec["kind"] === "string" ? rec["kind"] : "chat";
  const kind: GgufArtifactKind =
    rawKind === "projector" || rawKind === "vision_projector"
      ? "vision_projector"
      : rawKind === "lora_adapter" || rawKind === "adapter"
        ? "lora_adapter"
        : rawKind === "embedding"
          ? "embedding"
          : rawKind === "reranker"
            ? "reranker"
            : "chat";

  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.length > 0 ? v : null;
  const numArrOrNull = (v: unknown): ReadonlyArray<number> | null =>
    Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x))
      ? (v as ReadonlyArray<number>)
      : null;

  const architecture = strOrNull(rec["architecture"]);
  const fileType = numOrNull(rec["file_type"] ?? rec["fileType"]);
  const quantizationLabel =
    strOrNull(rec["quantization_label"] ?? rec["quantizationLabel"] ?? rec["quantization"]) ??
    resolveLlamaFileTypeLabel(fileType);

  const rawKvHeads = rec["head_count_kv"] ?? rec["headCountKv"];
  const headCountKv: number | ReadonlyArray<number> | null =
    numArrOrNull(rawKvHeads) ?? numOrNull(rawKvHeads);

  const tplObj =
    typeof rec["template_signals"] === "object" && rec["template_signals"] !== null
      ? (rec["template_signals"] as Record<string, unknown>)
      : typeof rec["chat_template"] === "object" && rec["chat_template"] !== null
        ? (rec["chat_template"] as Record<string, unknown>)
        : typeof rec["template"] === "object" && rec["template"] !== null
          ? (rec["template"] as Record<string, unknown>)
          : null;

  const rawThinking = strOrNull(tplObj?.["thinking_mode"] ?? tplObj?.["thinking_control"]);
  const thinkingMode: GgufThinkingMode =
    rawThinking === "enable_thinking" || rawThinking === "always" || rawThinking === "tags"
      ? rawThinking
      : "none";

  const tplSha = strOrNull(tplObj?.["sha256"] ?? rec["template_sha256"]);
  const templateSignals: GgufTemplateSignals = {
    present: Boolean(tplObj?.["present"] ?? tplSha !== null),
    sha256: tplSha,
    supportsTools: Boolean(tplObj?.["supports_tools"] ?? tplObj?.["has_tools"]),
    thinkingMode,
  };

  const pathSplit = parseShardSplitFromPath(opts?.path);

  return {
    ok: true,
    inspection: {
      ggufVersion: 3,
      tensorCount: numOrNull(rec["tensor_count"] ?? rec["tensorCount"]) ?? 0,
      metadataKvCount: numOrNull(rec["metadata_kv_count"] ?? rec["metadataKvCount"]) ?? 0,
      headerBytesRead: numOrNull(rec["header_bytes_read"] ?? rec["headerBytesRead"]) ?? 0,
      totalFileBytes: numOrNull(
        rec["total_file_bytes"] ?? rec["totalFileBytes"] ?? rec["size_bytes"],
      ),
      kind,
      refusalReason: describeNonChatArtifactRefusal(kind, architecture),
      generalName: strOrNull(rec["general_name"] ?? rec["name"]),
      generalType: strOrNull(rec["general_type"] ?? rec["type"]),
      architecture,
      fileType,
      quantizationLabel,
      blockCount: numOrNull(rec["block_count"] ?? rec["n_layer"] ?? rec["blockCount"]),
      embeddingLength: numOrNull(rec["embedding_length"] ?? rec["embeddingLength"]),
      headCount: numOrNull(rec["head_count"] ?? rec["headCount"]),
      headCountKv,
      keyLength: numOrNull(rec["key_length"] ?? rec["keyLength"]),
      valueLength: numOrNull(rec["value_length"] ?? rec["valueLength"]),
      slidingWindow: numOrNull(rec["sliding_window"] ?? rec["slidingWindow"]),
      slidingWindowLayerCount:
        numOrNull(rec["sliding_window_layer_count"] ?? rec["slidingWindowLayerCount"]) ?? 0,
      attentionLayerCount:
        numOrNull(rec["attention_layer_count"] ?? rec["attentionLayerCount"]) ?? 0,
      recurrentLayerCount:
        numOrNull(rec["recurrent_layer_count"] ?? rec["recurrentLayerCount"]) ?? 0,
      ssmStateBytesPerSeq:
        numOrNull(rec["ssm_state_bytes_per_seq"] ?? rec["ssmStateBytesPerSeq"]) ?? 0,
      qsaCompressRatios: numArrOrNull(rec["qsa_compress_ratios"] ?? rec["compress_ratios"]),
      indexerHeadCount: numOrNull(rec["indexer_head_count"] ?? rec["indexerHeadCount"]),
      indexerKeyLength: numOrNull(rec["indexer_key_length"] ?? rec["indexerKeyLength"]),
      pleEnabled: Boolean(
        rec["ple_enabled"] ??
          rec["pleEnabled"] ??
          ((numOrNull(rec["n_ple"]) ?? 0) > 0),
      ),
      gpuResidentBytes: numOrNull(rec["gpu_resident_bytes"] ?? rec["gpuResidentBytes"]),
      pleMmapBytes: numOrNull(rec["ple_mmap_bytes"] ?? rec["pleMmapBytes"]),
      nLayerNextn: numOrNull(rec["n_layer_nextn"] ?? rec["nLayerNextn"]) ?? 0,
      maxContextLength: numOrNull(
        rec["max_context_length"] ?? rec["context_length"] ?? rec["maxContextLength"],
      ),
      splitNo: numOrNull(rec["split_no"] ?? rec["splitNo"]) ?? pathSplit.splitNo,
      splitCount: numOrNull(rec["split_count"] ?? rec["splitCount"]) ?? pathSplit.splitCount,
      templateSignals,
    },
  };
}

export interface InspectViaSidecarOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxHeaderBytes?: number | undefined;
  readonly allowNativeFallback?: boolean | undefined;
  readonly execFileFn?:
    | ((
        file: string,
        args: readonly string[],
        options: { timeout: number; windowsHide: boolean },
      ) => Promise<{ stdout: string; stderr: string }>)
    | undefined;
}

/**
 * Runs `psionic-qwen4-serve --inspect-gguf <filePath>` when available, falling back seamlessly
 * to `inspectLocalGgufFile` with an identical normalized `GgufInspectResult` schema.
 */
export async function inspectGgufViaSidecarOrNative(
  filePath: string,
  sidecarBin?: string | null,
  opts?: InspectViaSidecarOptions,
): Promise<GgufInspectResult> {
  const allowFallback = opts?.allowNativeFallback ?? true;
  if (sidecarBin && (opts?.execFileFn !== undefined || fs.existsSync(sidecarBin))) {
    const runExec =
      opts?.execFileFn ??
      (async (file, args, options) => {
        const res = await execFileAsync(file, [...args], {
          timeout: options.timeout,
          windowsHide: options.windowsHide,
          encoding: "utf8",
        });
        return { stdout: res.stdout, stderr: res.stderr };
      });
    try {
      const { stdout } = await runExec(sidecarBin, ["--inspect-gguf", filePath], {
        timeout: opts?.timeoutMs ?? 5_000,
        windowsHide: true,
      });
      const parsed = parseSidecarInspectGgufJson(stdout, { path: filePath });
      if (parsed.ok || !allowFallback) {
        return parsed;
      }
    } catch (err) {
      if (!allowFallback) {
        return {
          ok: false,
          errorCode: "io_error",
          message: `Sidecar --inspect-gguf failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }
  return inspectLocalGgufFile(filePath, { maxHeaderBytes: opts?.maxHeaderBytes });
}
