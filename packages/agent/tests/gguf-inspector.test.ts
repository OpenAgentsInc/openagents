// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14359)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GGUF_HEADER_WASM_BYTE_LENGTH,
  GGUF_HEADER_WASM_SHA256,
  getGgufHeaderWasmBytes,
  scanGgufHeaderWithCoax,
} from "../src/sidecars/ggufHeaderKernel.ts";
import {
  GGUF_MAGIC_UINT32_LE,
  inspectGgufViaSidecarOrNative,
  inspectLocalGgufFile,
  LLAMA_FILE_TYPE_LABELS,
  MAX_ARRAY_DEPTH,
  parseGgufHeaderBytes,
  preflightHuggingFaceGguf,
  resolveLlamaFileTypeLabel,
} from "../src/sidecars/ggufInspector.ts";

const cleanupDirs: string[] = [];

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

type SyntheticKvSpec =
  | { readonly key: string; readonly type: "string"; readonly value: string }
  | { readonly key: string; readonly type: "u32"; readonly value: number }
  | { readonly key: string; readonly type: "i32"; readonly value: number }
  | { readonly key: string; readonly type: "u64"; readonly value: bigint }
  | { readonly key: string; readonly type: "f32"; readonly value: number }
  | { readonly key: string; readonly type: "bool"; readonly value: boolean }
  | {
      readonly key: string;
      readonly type: "array_u32";
      readonly values: ReadonlyArray<number>;
    }
  | {
      readonly key: string;
      readonly type: "array_f32";
      readonly values: ReadonlyArray<number>;
    }
  | {
      readonly key: string;
      readonly type: "array_bool";
      readonly values: ReadonlyArray<boolean>;
    }
  | {
      readonly key: string;
      readonly type: "array_string";
      readonly values: ReadonlyArray<string>;
    };

function encodeU64(v: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v), 0);
  return b;
}

function encodeU32(v: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function encodeString(s: string): Buffer {
  const utf8 = Buffer.from(s, "utf8");
  return Buffer.concat([encodeU64(utf8.byteLength), utf8]);
}

function buildSyntheticGgufHeader(
  entries: ReadonlyArray<SyntheticKvSpec>,
  opts?: { readonly version?: number; readonly tensorCount?: number; readonly trailingPadBytes?: number },
): Uint8Array {
  const parts: Buffer[] = [];
  parts.push(encodeU32(GGUF_MAGIC_UINT32_LE));
  parts.push(encodeU32(opts?.version ?? 3));
  parts.push(encodeU64(opts?.tensorCount ?? 12));
  parts.push(encodeU64(entries.length));

  for (const entry of entries) {
    parts.push(encodeString(entry.key));
    switch (entry.type) {
      case "string":
        parts.push(encodeU32(8), encodeString(entry.value));
        break;
      case "u32":
        parts.push(encodeU32(4), encodeU32(entry.value));
        break;
      case "i32": {
        const b = Buffer.alloc(4);
        b.writeInt32LE(entry.value, 0);
        parts.push(encodeU32(5), b);
        break;
      }
      case "u64":
        parts.push(encodeU32(10), encodeU64(entry.value));
        break;
      case "f32": {
        const b = Buffer.alloc(4);
        b.writeFloatLE(entry.value, 0);
        parts.push(encodeU32(6), b);
        break;
      }
      case "bool":
        parts.push(encodeU32(7), Buffer.from([entry.value ? 1 : 0]));
        break;
      case "array_u32": {
        parts.push(encodeU32(9), encodeU32(4), encodeU64(entry.values.length));
        const b = Buffer.alloc(entry.values.length * 4);
        entry.values.forEach((v, idx) => b.writeUInt32LE(v >>> 0, idx * 4));
        parts.push(b);
        break;
      }
      case "array_f32": {
        parts.push(encodeU32(9), encodeU32(6), encodeU64(entry.values.length));
        const b = Buffer.alloc(entry.values.length * 4);
        entry.values.forEach((v, idx) => b.writeFloatLE(v, idx * 4));
        parts.push(b);
        break;
      }
      case "array_bool": {
        parts.push(encodeU32(9), encodeU32(7), encodeU64(entry.values.length));
        parts.push(Buffer.from(entry.values.map((v) => (v ? 1 : 0))));
        break;
      }
      case "array_string": {
        parts.push(encodeU32(9), encodeU32(8), encodeU64(entry.values.length));
        for (const s of entry.values) {
          parts.push(encodeString(s));
        }
        break;
      }
    }
  }

  if (opts?.trailingPadBytes && opts.trailingPadBytes > 0) {
    parts.push(Buffer.alloc(opts.trailingPadBytes));
  }

  const out = Buffer.concat(parts);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function buildNestedArrayBombGguf(depth: number): Uint8Array {
  const parts: Buffer[] = [
    encodeU32(GGUF_MAGIC_UINT32_LE),
    encodeU32(3),
    encodeU64(0),
    encodeU64(1),
    encodeString("hostile.nested"),
    encodeU32(9), // top-level KV value_type = GGUF_TYPE_ARRAY
  ];
  for (let d = 0; d < depth; d += 1) {
    if (d < depth - 1) {
      parts.push(encodeU32(9)); // elem_type = ARRAY
      parts.push(encodeU64(1)); // count = 1
    } else {
      parts.push(encodeU32(4)); // elem_type = UINT32
      parts.push(encodeU64(1)); // count = 1
      parts.push(encodeU32(42));
    }
  }
  const out = Buffer.concat(parts);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

describe("GGUF v3 Binary Inspector & Hugging Face Range Preflight (#14359)", () => {
  it("maps the full LlamaFileType quantization table 0..37 accurately", () => {
    expect(Object.keys(LLAMA_FILE_TYPE_LABELS).length).toBeGreaterThanOrEqual(38);
    expect(resolveLlamaFileTypeLabel(0)).toBe("F32");
    expect(resolveLlamaFileTypeLabel(1)).toBe("F16");
    expect(resolveLlamaFileTypeLabel(2)).toBe("Q4_0");
    expect(resolveLlamaFileTypeLabel(7)).toBe("Q8_0");
    expect(resolveLlamaFileTypeLabel(15)).toBe("Q4_K_M");
    expect(resolveLlamaFileTypeLabel(20)).toBe("IQ2_XS");
    expect(resolveLlamaFileTypeLabel(25)).toBe("IQ4_NL");
    expect(resolveLlamaFileTypeLabel(30)).toBe("IQ4_XS");
    expect(resolveLlamaFileTypeLabel(32)).toBe("BF16");
    expect(resolveLlamaFileTypeLabel(36)).toBe("TQ1_0");
    expect(resolveLlamaFileTypeLabel(37)).toBe("TQ2_0");
    expect(resolveLlamaFileTypeLabel(null)).toBeNull();
  });

  it("inspects real Qwen4-35B-A3B Q4_K_M, mmproj BF16, MTP, LoRA, and embedding GGUF headers on disk", async () => {
    const qwen4Path =
      "/Users/christopherdavid/.openagents/models/qwen4-35b-a3b/Qwen4-35B-A3B-Q4_K_M.gguf";
    const mmprojPath =
      "/Users/christopherdavid/.openagents/models/qwen4-35b-a3b/mmproj-Qwen4-35B-A3B-BF16.gguf";
    const mtpPath =
      "/Users/christopherdavid/.openagents/models/qwen4-35b-a3b/mtp-Qwen4-35B-A3B-Q4_K_M.gguf";
    const loraPath =
      "/Users/christopherdavid/.openagents/models/inkling-2-mini-uncensored-lora/Inkling-2-Mini-Uncensored-LoRA.gguf";
    const embedPath =
      "/Users/christopherdavid/.openagents/models/nomic-embed-text-v1.5/nomic-embed-text-v1.5.Q8_0.gguf";

    const onDeveloperMac =
      process.platform === "darwin" &&
      fs.existsSync("/Users/christopherdavid/.openagents/models/qwen4-35b-a3b");

    if (onDeveloperMac) {
      expect(fs.existsSync(qwen4Path)).toBe(true);
      expect(fs.existsSync(mmprojPath)).toBe(true);
    }

    if (fs.existsSync(qwen4Path)) {
      const res = await inspectLocalGgufFile(qwen4Path);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.inspection.kind).toBe("chat");
        expect(res.inspection.refusalReason).toBeNull();
        expect(res.inspection.architecture).toBe("qwen4exp");
        expect(res.inspection.quantizationLabel).toBe("Q4_K_M");
        expect(res.inspection.blockCount).toBe(40);
        expect(res.inspection.embeddingLength).toBe(2048);
        expect(res.inspection.headCount).toBe(16);
        expect(res.inspection.headCountKv).toBe(2);
        expect(res.inspection.keyLength).toBe(256);
        expect(res.inspection.valueLength).toBe(256);
        expect(res.inspection.attentionLayerCount).toBe(10);
        expect(res.inspection.recurrentLayerCount).toBe(30);
        expect(res.inspection.ssmStateBytesPerSeq).toBe(66_846_720);
        expect(res.inspection.qsaCompressRatios?.length).toBe(40);
        expect(res.inspection.qsaCompressRatios?.filter((x) => x === 4).length).toBe(10);
        expect(res.inspection.pleEnabled).toBe(true);
        expect(res.inspection.maxContextLength).toBe(1_048_576);
        // Header exceeds 2 MiB due to 248K BPE tokens/merges -> escalated cleanly < 16 MiB.
        expect(res.inspection.headerBytesRead).toBeGreaterThan(2 * 1024 * 1024);
        expect(res.inspection.headerBytesRead).toBeLessThan(16 * 1024 * 1024);
        expect(res.inspection.templateSignals.present).toBe(true);
        expect(res.inspection.templateSignals.supportsTools).toBe(true);
        expect(res.inspection.templateSignals.thinkingMode).toBe("enable_thinking");
        expect(res.inspection.templateSignals.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }

    if (fs.existsSync(mmprojPath)) {
      const mmRes = await inspectLocalGgufFile(mmprojPath);
      expect(mmRes.ok).toBe(true);
      if (mmRes.ok) {
        expect(mmRes.inspection.kind).toBe("vision_projector");
        expect(mmRes.inspection.architecture).toBe("clip");
        expect(mmRes.inspection.quantizationLabel).toBe("BF16");
        expect(mmRes.inspection.refusalReason).toMatch(/Vision Companion/i);
      }
    }

    if (fs.existsSync(mtpPath)) {
      const mtpRes = await inspectLocalGgufFile(mtpPath);
      expect(mtpRes.ok).toBe(true);
      if (mtpRes.ok) {
        expect(mtpRes.inspection.architecture).toBe("qwen4exp");
        expect(mtpRes.inspection.nLayerNextn).toBe(1);
      }
    }

    if (fs.existsSync(loraPath)) {
      const loraRes = await inspectLocalGgufFile(loraPath);
      expect(loraRes.ok).toBe(true);
      if (loraRes.ok) {
        expect(loraRes.inspection.kind).toBe("lora_adapter");
        expect(loraRes.inspection.refusalReason).toMatch(/Adapter Overlay/i);
      }
    }

    if (fs.existsSync(embedPath)) {
      const embRes = await inspectLocalGgufFile(embedPath);
      expect(embRes.ok).toBe(true);
      if (embRes.ok) {
        expect(embRes.inspection.kind).toBe("embedding");
        expect(embRes.inspection.quantizationLabel).toBe("Q8_0");
      }
    }
  });

  it("classifies synthetic lora_adapter, embedding, reranker, vision_projector, and 2-shard chat headers", () => {
    const loraBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "qwen4exp" },
      { key: "general.type", type: "string", value: "adapter" },
      { key: "adapter.type", type: "string", value: "lora" },
      { key: "adapter.lora.alpha", type: "f32", value: 16 },
    ]);
    const loraRes = parseGgufHeaderBytes(loraBuf);
    expect(loraRes.ok).toBe(true);
    if (loraRes.ok) {
      expect(loraRes.inspection.kind).toBe("lora_adapter");
      expect(loraRes.inspection.quantizationLabel).toBe("LORA");
    }

    const embedBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "bert" },
      { key: "general.file_type", type: "u32", value: 7 },
      { key: "bert.pooling_type", type: "u32", value: 1 },
    ]);
    const embedRes = parseGgufHeaderBytes(embedBuf);
    expect(embedRes.ok).toBe(true);
    if (embedRes.ok) {
      expect(embedRes.inspection.kind).toBe("embedding");
      expect(embedRes.inspection.quantizationLabel).toBe("Q8_0");
    }

    const rerankBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "qwen3" },
      { key: "general.file_type", type: "u32", value: 15 },
      { key: "qwen3.pooling_type", type: "u32", value: 4 },
    ]);
    const rerankRes = parseGgufHeaderBytes(rerankBuf);
    expect(rerankRes.ok).toBe(true);
    if (rerankRes.ok) {
      expect(rerankRes.inspection.kind).toBe("reranker");
      expect(rerankRes.inspection.refusalReason).toMatch(/reranker/i);
    }

    // 40-layer hybrid per-layer `head_count_kv` array (retained because length 40 <= 256)
    // + 5,000-element `scores` array (skipped in O(1) arithmetic)
    // + 200-element `tokens` string array (sampled to 64)
    const perLayerKv = Array.from({ length: 40 }, (_, idx) => (idx % 4 === 3 ? 2 : 0));
    const bigScores = Array.from({ length: 5_000 }, (_, idx) => idx * 0.01);
    const vocabTokens = Array.from({ length: 200 }, (_, idx) => `tok_${idx}`);
    const alwaysThinkTemplate =
      "{% for m in messages %}{{ m.content }}{% endfor %}{% if add_generation_prompt %}<think>\n{% endif %}<tool_call>";

    const shardBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "qwen4exp" },
      { key: "general.file_type", type: "u32", value: 20 },
      { key: "qwen4exp.block_count", type: "u32", value: 40 },
      { key: "qwen4exp.embedding_length", type: "u32", value: 2048 },
      { key: "qwen4exp.attention.head_count", type: "u32", value: 16 },
      { key: "qwen4exp.attention.head_count_kv", type: "array_u32", values: perLayerKv },
      { key: "qwen4exp.ssm.inner_size", type: "u32", value: 4096 },
      { key: "qwen4exp.ssm.state_size", type: "u32", value: 128 },
      { key: "qwen4exp.ssm.group_count", type: "u32", value: 16 },
      { key: "qwen4exp.ssm.conv_kernel", type: "u32", value: 4 },
      { key: "tokenizer.ggml.tokens", type: "array_string", values: vocabTokens },
      { key: "tokenizer.ggml.scores", type: "array_f32", values: bigScores },
      { key: "tokenizer.chat_template", type: "string", value: alwaysThinkTemplate },
    ]);

    const shardRes = parseGgufHeaderBytes(shardBuf, {
      totalFileBytes: 12_949_957_632,
      path: "/models/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
    });
    expect(shardRes.ok).toBe(true);
    if (shardRes.ok) {
      expect(shardRes.inspection.kind).toBe("chat");
      expect(shardRes.inspection.quantizationLabel).toBe("IQ2_XS");
      expect(shardRes.inspection.headCountKv).toEqual(perLayerKv);
      expect(shardRes.inspection.attentionLayerCount).toBe(10);
      expect(shardRes.inspection.recurrentLayerCount).toBe(30);
      expect(shardRes.inspection.splitNo).toBe(0);
      expect(shardRes.inspection.splitCount).toBe(2);
      expect(shardRes.inspection.templateSignals.supportsTools).toBe(true);
      expect(shardRes.inspection.templateSignals.thinkingMode).toBe("always");
    }
  });

  it("enforces MAX_ARRAY_DEPTH = 64 against a 100-deep nested array bomb and rejects truncated/malformed headers", () => {
    expect(MAX_ARRAY_DEPTH).toBe(64);
    const bomb100 = buildNestedArrayBombGguf(100);
    const bombRes = parseGgufHeaderBytes(bomb100);
    expect(bombRes).toMatchObject({
      ok: false,
      errorCode: "array_depth_exceeded",
    });

    const safe64 = buildNestedArrayBombGguf(64);
    expect(parseGgufHeaderBytes(safe64).ok).toBe(true);

    expect(parseGgufHeaderBytes(new Uint8Array(10))).toMatchObject({
      ok: false,
      errorCode: "too_small",
    });

    expect(parseGgufHeaderBytes(Buffer.from("<!DOCTYPE html><html>not gguf</html>"))).toMatchObject({
      ok: false,
      errorCode: "invalid_magic",
    });

    const v2Buf = buildSyntheticGgufHeader([], { version: 2 });
    expect(parseGgufHeaderBytes(v2Buf)).toMatchObject({
      ok: false,
      errorCode: "unsupported_version",
    });

    const validChat = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "qwen4exp" },
      { key: "general.name", type: "string", value: "Qwen4-Test-Long-Name" },
    ]);
    const truncated = validChat.subarray(0, validChat.byteLength - 6);
    expect(parseGgufHeaderBytes(truncated)).toMatchObject({
      ok: false,
      errorCode: "truncated_header",
    });
  });

  it("performs HTTP Range preflight (206 + 2MiB->16MiB escalation, 401/403 gated repo, low disk, wrong kind, unsupported arch)", async () => {
    // 1. 206 Partial Content with > 2 MiB metadata block triggering single escalation to 16 MiB
    const bigPadString = "x".repeat(2_200_000);
    const largeHeaderGguf = buildSyntheticGgufHeader(
      [
        { key: "general.architecture", type: "string", value: "qwen4exp" },
        { key: "tokenizer.chat_template", type: "string", value: bigPadString + "<tool_call> enable_thinking" },
        { key: "general.file_type", type: "u32", value: 15 },
        { key: "qwen4exp.block_count", type: "u32", value: 40 },
      ],
      { trailingPadBytes: 4096 },
    );
    const simulatedRemoteTotal = 36_007_915_136;
    const seenRanges: string[] = [];

    const mockEscalatingFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      const range = headers.get("range") ?? "";
      seenRanges.push(range);
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const endInclusive = m ? Number(m[2]) : largeHeaderGguf.byteLength - 1;
      const slice = largeHeaderGguf.subarray(
        0,
        Math.min(endInclusive + 1, largeHeaderGguf.byteLength),
      );
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          "Content-Range": `bytes 0-${slice.byteLength - 1}/${simulatedRemoteTotal}`,
        },
      });
    };

    const okPreflight = await preflightHuggingFaceGguf(
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf",
      {
        fetchFn: mockEscalatingFetch,
        freeDiskBytes: 60 * 1024 ** 3,
        diskHeadroomBytes: 512 * 1024 * 1024,
        supportedArchitectures: ["qwen4exp", "inkling2_loop"],
      },
    );
    expect(seenRanges).toEqual(["bytes=0-2097151", "bytes=0-16777215"]);
    expect(okPreflight.ok).toBe(true);
    if (okPreflight.ok) {
      expect(okPreflight.rangeRequestsUsed).toBe(2);
      expect(okPreflight.totalBytes).toBe(simulatedRemoteTotal);
      expect(okPreflight.inspection.architecture).toBe("qwen4exp");
      expect(okPreflight.inspection.quantizationLabel).toBe("Q4_K_M");
    }

    // 2. Insufficient disk space refusal
    const lowDiskPreflight = await preflightHuggingFaceGguf(
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/Qwen4-35B-A3B-Q4_K_M.gguf",
      {
        fetchFn: mockEscalatingFetch,
        freeDiskBytes: 36_100_000_000,
        diskHeadroomBytes: 512 * 1024 * 1024,
      },
    );
    expect(lowDiskPreflight).toMatchObject({
      ok: false,
      refusalCode: "insufficient_disk_space",
      totalBytes: simulatedRemoteTotal,
    });

    // 3. 401 / 403 gated repository without token vs with token
    const gatedFetch: typeof fetch = async (_input, init) => {
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== "Bearer hf_validTestToken12345") {
        return new Response("Unauthorized", { status: 401 });
      }
      const smallChat = buildSyntheticGgufHeader([
        { key: "general.architecture", type: "string", value: "qwen4exp" },
        { key: "general.file_type", type: "u32", value: 7 },
      ]);
      return new Response(new Uint8Array(smallChat), {
        status: 206,
        headers: { "Content-Range": "bytes 0-127/1000000" },
      });
    };

    const gatedRefused = await preflightHuggingFaceGguf(
      "https://huggingface.co/private-org/Qwen4-Gated/resolve/main/model.gguf",
      { fetchFn: gatedFetch },
    );
    expect(gatedRefused).toMatchObject({
      ok: false,
      refusalCode: "gated_repo_token_required",
      httpStatus: 401,
    });

    const gatedAllowed = await preflightHuggingFaceGguf(
      "https://huggingface.co/private-org/Qwen4-Gated/resolve/main/model.gguf",
      { fetchFn: gatedFetch, hfToken: "hf_validTestToken12345" },
    );
    expect(gatedAllowed.ok).toBe(true);

    // 4. Wrong artifact kind (`vision_projector`) & unsupported architecture
    const mmprojBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "clip" },
      { key: "clip.has_vision_encoder", type: "bool", value: true },
    ]);
    const wrongKindRes = await preflightHuggingFaceGguf(
      "https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/resolve/main/mmproj.gguf",
      {
        fetchFn: async () =>
          new Response(new Uint8Array(mmprojBuf), {
            status: 206,
            headers: { "Content-Range": `bytes 0-${mmprojBuf.byteLength - 1}/902822368` },
          }),
      },
    );
    expect(wrongKindRes).toMatchObject({
      ok: false,
      refusalCode: "wrong_artifact_kind",
    });

    const unsupportedBuf = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "mamba" },
    ]);
    const unsupportedRes = await preflightHuggingFaceGguf(
      "https://huggingface.co/org/repo/resolve/main/mamba.gguf",
      {
        fetchFn: async () =>
          new Response(new Uint8Array(unsupportedBuf), {
            status: 206,
            headers: { "Content-Range": `bytes 0-${unsupportedBuf.byteLength - 1}/5000000` },
          }),
        supportedArchitectures: ["qwen4exp", "inkling2_loop"],
      },
    );
    expect(unsupportedRes).toMatchObject({
      ok: false,
      refusalCode: "unsupported_architecture",
    });
  });

  it("normalizes sidecar --inspect-gguf JSON and falls back cleanly to native inspection", async () => {
    const tmpDir = makeTempDir("oa-gguf-sidecar-");
    const ggufPath = path.join(tmpDir, "custom-qwen4.gguf");
    fs.writeFileSync(
      ggufPath,
      buildSyntheticGgufHeader([
        { key: "general.architecture", type: "string", value: "qwen4exp" },
        { key: "general.file_type", type: "u32", value: 15 },
        { key: "qwen4exp.block_count", type: "u32", value: 40 },
      ]),
    );

    const viaMockSidecar = await inspectGgufViaSidecarOrNative(
      ggufPath,
      "/mock/psionic-qwen4-serve",
      {
        execFileFn: async () => ({
          stdout: JSON.stringify({
            ok: true,
            kind: "projector",
            architecture: "clip",
            file_type: 32,
            n_layer: 27,
            template_signals: {
              present: false,
              sha256: null,
              supports_tools: false,
              thinking_mode: "none",
            },
          }),
          stderr: "",
        }),
      },
    );
    expect(viaMockSidecar.ok).toBe(true);
    if (viaMockSidecar.ok) {
      expect(viaMockSidecar.inspection.kind).toBe("vision_projector");
      expect(viaMockSidecar.inspection.quantizationLabel).toBe("BF16");
      expect(viaMockSidecar.inspection.blockCount).toBe(27);
    }

    // psionic-qwen4-serve --inspect-gguf v2 schema (size_bytes, quantization, context_length, template)
    const viaV2Sidecar = await inspectGgufViaSidecarOrNative(
      ggufPath,
      "/mock/psionic-qwen4-serve",
      {
        execFileFn: async () => ({
          stdout: JSON.stringify({
            ok: true,
            path: ggufPath,
            size_bytes: 36_007_915_136,
            gguf_version: 3,
            kind: "chat",
            architecture: "qwen4exp",
            quantization: "Q4_K_M",
            block_count: 40,
            embedding_length: 2048,
            head_count: 16,
            head_count_kv: 2,
            key_length: 256,
            value_length: 256,
            sliding_window: 0,
            attention_layer_count: 10,
            recurrent_layer_count: 30,
            ssm_state_bytes_per_seq: 19_660_800,
            ple_enabled: true,
            gpu_resident_bytes: 21_916_594_688,
            ple_mmap_bytes: 14_080_315_392,
            n_layer_nextn: 1,
            context_length: 1_048_576,
            split_no: 0,
            split_count: 1,
            template: {
              present: true,
              sha256: "fa5c7fb06ab489f810663114f507c0473460162d89721c3b6b85081a1b65da4f",
              supports_tools: true,
              thinking_mode: "enable_thinking",
            },
            error: null,
          }),
          stderr: "",
        }),
      },
    );
    expect(viaV2Sidecar.ok).toBe(true);
    if (viaV2Sidecar.ok) {
      expect(viaV2Sidecar.inspection.totalFileBytes).toBe(36_007_915_136);
      expect(viaV2Sidecar.inspection.quantizationLabel).toBe("Q4_K_M");
      expect(viaV2Sidecar.inspection.maxContextLength).toBe(1_048_576);
      expect(viaV2Sidecar.inspection.templateSignals).toEqual({
        present: true,
        sha256: "fa5c7fb06ab489f810663114f507c0473460162d89721c3b6b85081a1b65da4f",
        supportsTools: true,
        thinkingMode: "enable_thinking",
      });
    }

    // Fallback to native file inspection when sidecar lacks `--inspect-gguf`
    const viaFallback = await inspectGgufViaSidecarOrNative(
      ggufPath,
      "/mock/older-psionic-qwen4-serve",
      {
        execFileFn: async () => {
          throw new Error("unknown flag --inspect-gguf");
        },
      },
    );
    expect(viaFallback.ok).toBe(true);
    if (viaFallback.ok) {
      expect(viaFallback.inspection.kind).toBe("chat");
      expect(viaFallback.inspection.architecture).toBe("qwen4exp");
      expect(viaFallback.inspection.quantizationLabel).toBe("Q4_K_M");
      expect(viaFallback.inspection.blockCount).toBe(40);
    }
  });

  it("executes freestanding zero-import Coax gguf-header.wasm kernel with exact Range need_more_bytes vs EOF discrimination", () => {
    const wasmBytes = getGgufHeaderWasmBytes();
    expect(wasmBytes.byteLength).toBe(GGUF_HEADER_WASM_BYTE_LENGTH);
    expect(crypto.createHash("sha256").update(wasmBytes).digest("hex")).toBe(
      GGUF_HEADER_WASM_SHA256,
    );
    const mod = new WebAssembly.Module(wasmBytes as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const fullHeader = buildSyntheticGgufHeader([
      { key: "general.architecture", type: "string", value: "qwen3moe" },
      { key: "general.name", type: "string", value: "Qwen4-35B-A3B" },
      { key: "general.file_type", type: "u32", value: 15 },
      { key: "tokenizer.chat_template", type: "string", value: "{{ messages }}" },
      { key: "qwen3moe.rope.dims", type: "array_u32", values: [16, 24, 24, 24] },
    ]);
    const padded = Buffer.concat([Buffer.from(fullHeader), Buffer.alloc(128)]);
    const okRes = scanGgufHeaderWithCoax(padded, { totalFileBytes: padded.byteLength });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("ok");
    expect(okRes.headerBytesConsumed).toBe(fullHeader.byteLength);
    expect(okRes.kind).toBe("chat");
    expect(okRes.architecture).toBe("qwen3moe");
    expect(okRes.fileType).toBe(15);

    const partialWindow = fullHeader.subarray(0, 40);
    const rangeRes = scanGgufHeaderWithCoax(partialWindow, { totalFileBytes: 1_048_576 });
    expect(rangeRes.ok).toBe(false);
    expect(rangeRes.status).toBe("need_more_bytes");
    expect(rangeRes.needsMoreBytes).toBe(true);
    expect(rangeRes.inspectErrorCode).toBe("truncated_header");

    const eofRes = scanGgufHeaderWithCoax(partialWindow, {
      totalFileBytes: partialWindow.byteLength,
    });
    expect(eofRes.ok).toBe(false);
    expect(eofRes.status).toBe("truncated_eof");
    expect(eofRes.needsMoreBytes).toBe(false);
    expect(eofRes.inspectErrorCode).toBe("truncated_header");
  });
});
