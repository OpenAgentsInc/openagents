// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14966)
/**
 * Synchronous zero-import WebAssembly fast-path accelerator for zero-tensor GGUF v3
 * header validation and artifact classification (`#14966`).
 *
 * Compiled reproducibly from `runtime/local/kernels/gguf-header.coax` (`#authority`,
 * 0 surviving mutants) via `coax c --release --freestanding --no-float --library` +
 * `clang --target=wasm32 -nostdlib` + `wasm-opt -Oz` (`runtime/local/kernels/build-wasm.sh`).
 */

export type GgufKernelArtifactKind =
  | "chat"
  | "vision_projector"
  | "lora_adapter"
  | "embedding"
  | "reranker";

export type GgufKernelErrorCode =
  | "too_small"
  | "invalid_magic"
  | "unsupported_version"
  | "truncated_header"
  | "array_depth_exceeded"
  | "invalid_value_type"
  | "corrupt_header";

export type GgufKernelStatus =
  | "ok"
  | "too_small"
  | "need_more_bytes"
  | "truncated_eof"
  | "invalid_magic"
  | "unsupported_version"
  | "array_depth_exceeded"
  | "invalid_value_type"
  | "corrupt_header";

export interface GgufKernelScanResult {
  readonly status: GgufKernelStatus;
  readonly ok: boolean;
  readonly needsMoreBytes: boolean;
  readonly version: number;
  readonly tensorCount: number;
  readonly metadataKvCount: number;
  readonly headerBytesConsumed: number;
  readonly kind: GgufKernelArtifactKind;
  readonly fileType: number | null;
  readonly architecture: string | null;
  readonly generalType: string | null;
  readonly generalName: string | null;
  readonly chatTemplate: string | null;
  readonly inspectErrorCode: GgufKernelErrorCode | null;
}

export const GGUF_HEADER_WASM_SHA256 =
  "f4adbd1358cdb18132691d507cc6c48d2ff7f57db06c406b5247b4e2897b9feb";
export const GGUF_HEADER_WASM_BYTE_LENGTH = 4476;

const GGUF_OUT_WORDS = 15;
const GGUF_RESET_MEMORY_THRESHOLD_BYTES = 8 * 1024 * 1024;
const WASM_PAGE_BYTES = 65_536;

// Embedded standalone zero-import Wasm binary built from runtime/local/kernels/gguf-header.coax.
// BEGIN_GGUF_HEADER_WASM_BASE64
export const GGUF_HEADER_WASM_BASE64 =
  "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";
// END_GGUF_HEADER_WASM_BASE64

interface GgufWasmExports {
  readonly memory: WebAssembly.Memory;
  readonly __heap_base: WebAssembly.Global;
  readonly coax_gguf_scan_header: (
    bufPtr: number,
    bufLen: number,
    totalFileBytes: bigint,
    outPtr: number,
    outLen: number,
  ) => number;
}

let cachedWasmBytes: Uint8Array | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedExports: GgufWasmExports | null = null;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export function getGgufHeaderWasmBytes(): Uint8Array {
  if (cachedWasmBytes !== null) {
    return cachedWasmBytes;
  }
  const buf = Buffer.from(GGUF_HEADER_WASM_BASE64, "base64");
  cachedWasmBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return cachedWasmBytes;
}

function getGgufWasmExports(): GgufWasmExports {
  if (cachedExports !== null) {
    return cachedExports;
  }
  if (cachedModule === null) {
    const bytes = getGgufHeaderWasmBytes();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    if (WebAssembly.Module.imports(mod).length !== 0) {
      throw new Error("gguf-header.wasm must be a standalone zero-import Coax module.");
    }
    cachedModule = mod;
  }
  const instance = new WebAssembly.Instance(cachedModule);
  cachedExports = instance.exports as unknown as GgufWasmExports;
  return cachedExports;
}

function decodeKind(code: number): GgufKernelArtifactKind {
  switch (code) {
    case 1:
      return "vision_projector";
    case 2:
      return "lora_adapter";
    case 3:
      return "embedding";
    case 4:
      return "reranker";
    default:
      return "chat";
  }
}

function decodeStatus(code: number): GgufKernelStatus {
  switch (code) {
    case 0:
      return "ok";
    case 1:
      return "too_small";
    case 2:
      return "need_more_bytes";
    case 3:
      return "truncated_eof";
    case 4:
      return "invalid_magic";
    case 5:
      return "unsupported_version";
    case 6:
      return "array_depth_exceeded";
    case 7:
      return "invalid_value_type";
    default:
      return "corrupt_header";
  }
}

function toInspectErrorCode(
  status: GgufKernelStatus,
  byteLength: number,
): GgufKernelErrorCode | null {
  if (status === "ok") {
    return null;
  }
  if (byteLength < 24 || status === "too_small") {
    return "too_small";
  }
  switch (status) {
    case "need_more_bytes":
    case "truncated_eof":
      return "truncated_header";
    case "invalid_magic":
      return "invalid_magic";
    case "unsupported_version":
      return "unsupported_version";
    case "array_depth_exceeded":
      return "array_depth_exceeded";
    case "invalid_value_type":
      return "invalid_value_type";
    case "corrupt_header":
      return "corrupt_header";
  }
}

function sliceUtf8OrNull(buf: Uint8Array, off: number, len: number): string | null {
  if (len <= 0 || off < 0 || off + len > buf.byteLength) {
    return null;
  }
  return utf8Decoder.decode(buf.subarray(off, off + len));
}

/**
 * Validates and scans a GGUF v3 header buffer synchronously inside the `#authority`
 * Coax freestanding Wasm kernel with zero heap allocations inside Coax.
 */
export function scanGgufHeaderWithCoax(
  buf: Uint8Array,
  opts?: { readonly totalFileBytes?: number | null | undefined },
): GgufKernelScanResult {
  const exports = getGgufWasmExports();
  const heapBase = Number(exports.__heap_base.value);
  const outPtr = (heapBase + 7) & ~7;
  const inPtr = outPtr + 64;
  const neededBytes = inPtr + buf.byteLength;

  const currentBytes = exports.memory.buffer.byteLength;
  if (neededBytes > currentBytes) {
    const extraPages = Math.ceil((neededBytes - currentBytes) / WASM_PAGE_BYTES);
    exports.memory.grow(extraPages);
  }

  try {
    if (buf.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, inPtr, buf.byteLength).set(buf);
    }

    const totalArg =
      typeof opts?.totalFileBytes === "number" &&
      Number.isSafeInteger(opts.totalFileBytes) &&
      opts.totalFileBytes >= 0
        ? BigInt(opts.totalFileBytes)
        : -1n;

    exports.coax_gguf_scan_header(inPtr, buf.byteLength, totalArg, outPtr, GGUF_OUT_WORDS);

    const outWords = new Int32Array(exports.memory.buffer, outPtr, GGUF_OUT_WORDS);
    const status = decodeStatus(outWords[0]!);
    const version = outWords[1]! >>> 0;
    const tensorCount = outWords[2]!;
    const metadataKvCount = outWords[3]!;
    const headerBytesConsumed = outWords[4]! >>> 0;
    const kind = decodeKind(outWords[5]!);
    const rawFileType = outWords[6]!;

    return {
      status,
      ok: status === "ok",
      needsMoreBytes: status === "need_more_bytes",
      version,
      tensorCount,
      metadataKvCount,
      headerBytesConsumed,
      kind,
      fileType: rawFileType >= 0 ? rawFileType : null,
      architecture: sliceUtf8OrNull(buf, outWords[7]!, outWords[8]!),
      generalType: sliceUtf8OrNull(buf, outWords[9]!, outWords[10]!),
      generalName: sliceUtf8OrNull(buf, outWords[11]!, outWords[12]!),
      chatTemplate: sliceUtf8OrNull(buf, outWords[13]!, outWords[14]!),
      inspectErrorCode: toInspectErrorCode(status, buf.byteLength),
    };
  } finally {
    if (exports.memory.buffer.byteLength > GGUF_RESET_MEMORY_THRESHOLD_BYTES) {
      cachedExports = null;
    }
  }
}
