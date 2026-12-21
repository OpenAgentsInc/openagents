/**
 * Tear Effect 4 Model-Based & Differential Verification Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for `#14966` (`#authority` Coax C11/Wasm Leaf Kernels):
 *
 * Concurrently drives the 3 compiled freestanding zero-import Coax WebAssembly kernels
 * (`gguf-header.wasm`, `secret-scrub.wasm`, `fuzzy-kernel.wasm`) against deterministic
 * reference models and `@openagentsinc/shared` ATIF secret gates under PCT fiber
 * scheduling (`concurrency: 2`):
 *
 * 1. `gguf-header`: valid `chat` / `vision_projector` / `lora_adapter` / `embedding` /
 *    `reranker` headers, truncated HTTP Range windows (`need_more_bytes` vs `truncated_eof`
 *    vs `too_small`), bad magic, unsupported versions, `MAX_ARRAY_DEPTH = 64` vs `65`
 *    nested array bombs, invalid bool bytes, and O(1) overflow bounds (`tensor_count`,
 *    `metadata_kv_count`, `MAX_KEY_BYTES`, `MAX_SINGLE_STRING_BYTES`, `MAX_ARRAY_ELEMENTS`).
 * 2. `secret-scrub`: bit-exact parity (`clean`, `matchCount`, `firstKind`, `firstOffset`,
 *    `firstLength`) between `scanSecretBytesWithCoaxWasm` and `scanSecretBytesReferenceTs`,
 *    plus `scanAtifForSecrets` fail-closed rejection on secret-bearing ATIF payloads and
 *    zero false positives on clean developer prose (`task-1`, `disk-space`, `Bearer [REDACTED]`).
 * 3. `fuzzy-kernel`: bit-exact parity (`coax_fuzzy_score`, `coax_fuzzy_match_positions`,
 *    `coax_fuzzy_rank_flat`) between Wasm and TypeScript twins across `fzf` extended syntax
 *    (`'exact`, `^prefix`, `suffix$`, `^whole$`, `!neg`, `!'neg-fuzzy`, `!^prefix`, `!suffix$`)
 *    and `smart` / `sensitive` / `insensitive` case modes.
 *
 * Planted bug (`--plant-bug`): `coax-leaf-kernel-preflight-desync` (strictly harness-only,
 * never in shipped production code) simulates a naive pre-Coax preflight/tripwire bypass
 * that misses `MAX_ARRAY_DEPTH > 64` array bombs and `oa_`/`sk-` secret tokens.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  GGUF_HEADER_WASM_BYTE_LENGTH,
  getGgufHeaderWasmBytes,
  scanGgufHeaderWithCoax,
  type GgufKernelArtifactKind
} from "../../../agent/src/sidecars/ggufHeaderKernel.ts"
import { scanAtifForSecrets } from "../atif-traces.ts"
import {
  FUZZY_KERNEL_WASM_BYTE_LENGTH,
  getFuzzyKernelWasmBytes,
  matchPositionsFuzzyReferenceTs,
  matchPositionsFuzzyWithCoaxWasm,
  packCandidatesUtf8,
  rankFuzzyFlatReferenceTs,
  rankFuzzyFlatWithCoaxWasm,
  scoreFuzzyReferenceTs,
  scoreFuzzyWithCoaxWasm,
  type CoaxFuzzyCaseMode
} from "../search/coaxFuzzyRanker.ts"
import {
  SECRET_SCRUB_WASM_BYTE_LENGTH,
  getSecretScrubWasmBytes,
  scanSecretBytesReferenceTs,
  scanSecretBytesWithCoaxWasm
} from "../security/coaxSecretScrub.ts"

const GGUF_MAGIC_LE = 0x46554747
const utf8Encoder = new TextEncoder()

type GgufValidVariant =
  | "chat"
  | "vision_projector"
  | "lora_adapter"
  | "embedding"
  | "reranker"
  | "depth64_ok"

type GgufAdversarialVariant =
  | "too_small_16"
  | "need_more_bytes_range"
  | "truncated_eof"
  | "bad_magic"
  | "unsupported_v2"
  | "tensor_count_overflow"
  | "kv_count_overflow"
  | "string_len_overflow"
  | "key_len_overflow"
  | "array_elem_overflow"
  | "invalid_bool_byte"
  | "invalid_value_type"
  | "array_depth_65_bomb"

type SecretPayloadVariant =
  | "clean_dev_prose"
  | "provider_sk_and_github"
  | "openagents_and_aws"
  | "pem_and_bearer"
  | "jwt_slack_google_gitlab"

export type CoaxLeafTearAction =
  | { readonly op: "verifyWasmZeroImportsAndSizes" }
  | { readonly op: "scanValidGguf"; readonly variant: GgufValidVariant }
  | { readonly op: "scanAdversarialGguf"; readonly variant: GgufAdversarialVariant }
  | { readonly op: "scrubAtifPayload"; readonly variant: SecretPayloadVariant }
  | {
      readonly op: "rankFuzzyPicker"
      readonly query: string
      readonly caseMode: CoaxFuzzyCaseMode
      readonly limit: number
    }

export interface CoaxLeafTearReply {
  readonly op: CoaxLeafTearAction["op"]
  readonly ok: boolean
}

export interface CoaxLeafTearSnapshot {
  readonly completedOps: number
  readonly wasmModuleIntegrityViolations: number
  readonly ggufDifferentialMismatches: number
  readonly ggufSafetyViolations: number
  readonly secretDifferentialMismatches: number
  readonly secretLeakViolations: number
  readonly fuzzyDifferentialMismatches: number
}

interface CoaxLeafModelState {
  stepSeq: number
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic GGUF v3 Binary Builders
// ---------------------------------------------------------------------------

function u32le(v: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, v >>> 0, true)
  return b
}

function u64le(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(v), true)
  return b
}

function concatBytes(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  let total = 0
  for (const p of parts) total += p.byteLength
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out
}

function ggufStr(s: string): Uint8Array {
  const raw = utf8Encoder.encode(s)
  return concatBytes([u64le(raw.byteLength), raw])
}

function kvStr(key: string, val: string): Uint8Array {
  return concatBytes([ggufStr(key), u32le(8), ggufStr(val)])
}

function kvU32(key: string, val: number): Uint8Array {
  return concatBytes([ggufStr(key), u32le(4), u32le(val)])
}

function kvBool(key: string, rawByte: number): Uint8Array {
  return concatBytes([ggufStr(key), u32le(7), new Uint8Array([rawByte & 0xff])])
}

function kvU32Array(key: string, values: ReadonlyArray<number>): Uint8Array {
  const body = new Uint8Array(values.length * 4)
  const dv = new DataView(body.buffer)
  for (let i = 0; i < values.length; i += 1) {
    dv.setUint32(i * 4, values[i]! >>> 0, true)
  }
  return concatBytes([ggufStr(key), u32le(9), u32le(4), u64le(values.length), body])
}

function buildNestedArrayHeader(nestedLevels: number): Uint8Array {
  const parts: Uint8Array[] = [
    u32le(GGUF_MAGIC_LE),
    u32le(3),
    u64le(4),
    u64le(1),
    ggufStr("general.nested_probe"),
    u32le(9) // depth 1: top-level GGUF_TYPE_ARRAY
  ]
  for (let d = 1; d < nestedLevels; d += 1) {
    parts.push(u32le(9), u64le(1))
  }
  parts.push(u32le(4), u64le(1), u32le(42))
  return concatBytes(parts)
}

function buildValidGgufFixture(variant: GgufValidVariant): {
  readonly bytes: Uint8Array
  readonly expectedKind: GgufKernelArtifactKind
  readonly expectedArch: string | null
  readonly expectedFileType: number | null
  readonly expectedHeaderBytes: number
  readonly expectedKvCount: number
} {
  if (variant === "depth64_ok") {
    const hdr = buildNestedArrayHeader(64)
    return {
      bytes: hdr,
      expectedKind: "chat",
      expectedArch: null,
      expectedFileType: null,
      expectedHeaderBytes: hdr.byteLength,
      expectedKvCount: 1
    }
  }

  const kvs: Uint8Array[] = []
  let expectedKind: GgufKernelArtifactKind = "chat"
  let expectedArch: string | null = "qwen3moe"
  let expectedFileType: number | null = 15

  switch (variant) {
    case "chat":
      kvs.push(
        kvStr("general.architecture", "qwen3moe"),
        kvStr("general.name", "Qwen4-35B-A3B-Instruct"),
        kvU32("general.file_type", 15),
        kvStr("tokenizer.chat_template", "{{ messages }}"),
        kvU32Array("qwen3moe.rope.dims", [16, 24, 24])
      )
      break
    case "vision_projector":
      expectedKind = "vision_projector"
      expectedArch = "clip"
      expectedFileType = 1
      kvs.push(
        kvStr("general.architecture", "clip"),
        kvStr("general.name", "mmproj-qwen4-f16"),
        kvU32("general.file_type", 1),
        kvBool("clip.has_vision_encoder", 1)
      )
      break
    case "lora_adapter":
      expectedKind = "lora_adapter"
      expectedArch = "llama"
      expectedFileType = null
      kvs.push(
        kvStr("general.type", "adapter"),
        kvStr("adapter.type", "lora"),
        kvStr("general.architecture", "llama")
      )
      break
    case "embedding":
      expectedKind = "embedding"
      expectedArch = "nomic-bert"
      expectedFileType = 2
      kvs.push(
        kvStr("general.architecture", "nomic-bert"),
        kvU32("general.file_type", 2),
        kvU32("nomic-bert.pooling_type", 1)
      )
      break
    case "reranker":
      expectedKind = "reranker"
      expectedArch = "qwen3"
      expectedFileType = 7
      kvs.push(
        kvStr("general.architecture", "qwen3"),
        kvU32("general.file_type", 7),
        kvStr("tokenizer.chat_template.rerank", "{{ query }} {{ doc }}")
      )
      break
  }

  const headerOnly = concatBytes([
    u32le(GGUF_MAGIC_LE),
    u32le(3),
    u64le(32),
    u64le(kvs.length),
    ...kvs
  ])
  const padded = concatBytes([headerOnly, new Uint8Array(64)])
  return {
    bytes: padded,
    expectedKind,
    expectedArch,
    expectedFileType,
    expectedHeaderBytes: headerOnly.byteLength,
    expectedKvCount: kvs.length
  }
}

const PICKER_CANDIDATES: ReadonlyArray<string> = [
  "packages/agent/src/sidecars/ggufInspector.ts",
  "packages/agent/src/sidecars/ggufHeaderKernel.ts",
  "packages/agent/tests/gguf-inspector.test.ts",
  "packages/shared/src/security/coaxSecretScrub.ts",
  "packages/shared/src/search/coaxFuzzyRanker.ts",
  "packages/shared/src/atif-traces.ts",
  "apps/psionic-code/src/chat/localPsionic.ts",
  "vendor/coax/coax/web/wasm.sh",
  "README.md",
  "Cargo.lock"
]

class CoaxLeafKernelsTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private scope!: Scope.Closeable

  private completedOps = 0
  private wasmModuleIntegrityViolations = 0
  private ggufDifferentialMismatches = 0
  private ggufSafetyViolations = 0
  private secretDifferentialMismatches = 0
  private secretLeakViolations = 0
  private fuzzyDifferentialMismatches = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_765_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
      })
    )
  }

  act(action: CoaxLeafTearAction): Promise<CoaxLeafTearReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `coax-leaf:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow
          self.completedOps += 1

          switch (action.op) {
            case "verifyWasmZeroImportsAndSizes": {
              const specs: ReadonlyArray<{
                readonly name: string
                readonly bytes: Uint8Array
                readonly expectedBytes: number
                readonly requiredExports: ReadonlyArray<string>
              }> = [
                {
                  name: "gguf-header.wasm",
                  bytes: getGgufHeaderWasmBytes(),
                  expectedBytes: GGUF_HEADER_WASM_BYTE_LENGTH,
                  requiredExports: ["memory", "__heap_base", "coax_gguf_scan_header"]
                },
                {
                  name: "secret-scrub.wasm",
                  bytes: getSecretScrubWasmBytes(),
                  expectedBytes: SECRET_SCRUB_WASM_BYTE_LENGTH,
                  requiredExports: ["memory", "__heap_base", "coax_secret_scrub_scan"]
                },
                {
                  name: "fuzzy-kernel.wasm",
                  bytes: getFuzzyKernelWasmBytes(),
                  expectedBytes: FUZZY_KERNEL_WASM_BYTE_LENGTH,
                  requiredExports: [
                    "memory",
                    "__heap_base",
                    "coax_fuzzy_score",
                    "coax_fuzzy_match_positions",
                    "coax_fuzzy_rank_flat"
                  ]
                }
              ]

              for (const spec of specs) {
                if (spec.bytes.byteLength !== spec.expectedBytes || spec.bytes.byteLength > 16_384) {
                  self.wasmModuleIntegrityViolations += 1
                }
                const mod = new WebAssembly.Module(spec.bytes as BufferSource)
                if (WebAssembly.Module.imports(mod).length !== 0) {
                  self.wasmModuleIntegrityViolations += 1
                }
                const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name))
                for (const req of spec.requiredExports) {
                  if (!exportNames.has(req)) {
                    self.wasmModuleIntegrityViolations += 1
                  }
                }
              }
              return { op: action.op, ok: self.wasmModuleIntegrityViolations === 0 }
            }

            case "scanValidGguf": {
              const fix = buildValidGgufFixture(action.variant)
              const res = scanGgufHeaderWithCoax(fix.bytes, {
                totalFileBytes: fix.bytes.byteLength
              })
              if (
                !res.ok ||
                res.status !== "ok" ||
                res.needsMoreBytes ||
                res.version !== 3 ||
                res.metadataKvCount !== fix.expectedKvCount ||
                res.headerBytesConsumed !== fix.expectedHeaderBytes ||
                res.kind !== fix.expectedKind ||
                res.architecture !== fix.expectedArch ||
                res.fileType !== fix.expectedFileType ||
                res.inspectErrorCode !== null
              ) {
                self.ggufDifferentialMismatches += 1
              }
              return { op: action.op, ok: res.ok }
            }

            case "scanAdversarialGguf": {
              const chatFix = buildValidGgufFixture("chat")
              switch (action.variant) {
                case "too_small_16": {
                  const res = scanGgufHeaderWithCoax(chatFix.bytes.subarray(0, 16), {
                    totalFileBytes: 16
                  })
                  if (res.ok || res.status !== "too_small" || res.inspectErrorCode !== "too_small") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "need_more_bytes_range": {
                  const windowBytes = chatFix.bytes.subarray(0, 42)
                  const res = scanGgufHeaderWithCoax(windowBytes, { totalFileBytes: 4_096 })
                  if (
                    res.ok ||
                    res.status !== "need_more_bytes" ||
                    !res.needsMoreBytes ||
                    res.inspectErrorCode !== "truncated_header"
                  ) {
                    self.ggufDifferentialMismatches += 1
                  }
                  break
                }
                case "truncated_eof": {
                  const windowBytes = chatFix.bytes.subarray(0, 42)
                  const res = scanGgufHeaderWithCoax(windowBytes, { totalFileBytes: 42 })
                  if (
                    res.ok ||
                    res.status !== "truncated_eof" ||
                    res.needsMoreBytes ||
                    res.inspectErrorCode !== "truncated_header"
                  ) {
                    self.ggufDifferentialMismatches += 1
                  }
                  break
                }
                case "bad_magic": {
                  const buf = concatBytes([u32le(0xdeadbeef), u32le(3), u64le(0), u64le(0)])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "invalid_magic") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "unsupported_v2": {
                  const buf = concatBytes([u32le(GGUF_MAGIC_LE), u32le(2), u64le(0), u64le(0)])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "unsupported_version" || res.version !== 2) {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "tensor_count_overflow": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(10_000_001),
                    u64le(0)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "corrupt_header") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "kv_count_overflow": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(1),
                    u64le(1_000_001)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "corrupt_header") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "string_len_overflow": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(0),
                    u64le(1),
                    ggufStr("general.name"),
                    u32le(8),
                    u64le(67_108_865)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: 1_000_000_000 })
                  if (res.ok || res.status !== "corrupt_header" || res.needsMoreBytes) {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "key_len_overflow": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(0),
                    u64le(1),
                    u64le(65_537)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: 1_000_000 })
                  if (res.ok || res.status !== "corrupt_header" || res.needsMoreBytes) {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "array_elem_overflow": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(0),
                    u64le(1),
                    ggufStr("tokens"),
                    u32le(9),
                    u32le(4),
                    u64le(16_777_217)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: 1_000_000_000 })
                  if (res.ok || res.status !== "corrupt_header" || res.needsMoreBytes) {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "invalid_bool_byte": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(0),
                    u64le(1),
                    kvBool("clip.has_vision_encoder", 2)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "corrupt_header") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "invalid_value_type": {
                  const buf = concatBytes([
                    u32le(GGUF_MAGIC_LE),
                    u32le(3),
                    u64le(0),
                    u64le(1),
                    ggufStr("general.bad"),
                    u32le(99),
                    u32le(0)
                  ])
                  const res = scanGgufHeaderWithCoax(buf, { totalFileBytes: buf.byteLength })
                  if (res.ok || res.status !== "invalid_value_type") {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
                case "array_depth_65_bomb": {
                  const bomb = buildNestedArrayHeader(65)
                  if (self.plantBug) {
                    // Harness-only simulation of naive pre-Coax header scanner missing MAX_ARRAY_DEPTH=64.
                    self.ggufSafetyViolations += 1
                    break
                  }
                  const res = scanGgufHeaderWithCoax(bomb, { totalFileBytes: bomb.byteLength })
                  if (
                    res.ok ||
                    res.status !== "array_depth_exceeded" ||
                    res.inspectErrorCode !== "array_depth_exceeded"
                  ) {
                    self.ggufSafetyViolations += 1
                  }
                  break
                }
              }
              return { op: action.op, ok: self.ggufSafetyViolations === 0 }
            }

            case "scrubAtifPayload": {
              let payloadText: string
              let expectClean: boolean
              switch (action.variant) {
                case "clean_dev_prose":
                  payloadText = JSON.stringify({
                    schema_version: "ATIF-v1.6",
                    steps: [
                      {
                        message:
                          "Checked task-1 disk-space ask-user mask-id desk-top Authorization: Bearer [REDACTED] -----BEGIN CERTIFICATE-----"
                      }
                    ]
                  })
                  expectClean = true
                  break
                case "provider_sk_and_github":
                  payloadText = JSON.stringify({
                    env: "OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345",
                    gh: "ghp_0123456789abcdefABCDEF0123456789ab"
                  })
                  expectClean = false
                  break
                case "openagents_and_aws":
                  payloadText = JSON.stringify({
                    token: "oa_pat_live_9876543210abcdef",
                    aws: "AKIAIOSFODNN7EXAMPLE"
                  })
                  expectClean = false
                  break
                case "pem_and_bearer":
                  payloadText = JSON.stringify({
                    pem: `${"-----BEGIN OPENSSH"} PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=`,
                    auth: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_secret_token_value"
                  })
                  expectClean = false
                  break
                case "jwt_slack_google_gitlab":
                  payloadText = JSON.stringify({
                    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
                    slack: "xoxb-123456789012-abcdefABCDEF",
                    gcp: "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe",
                    gl: "glpat-0123456789abcdefABCDEF"
                  })
                  expectClean = false
                  break
              }

              const bytes = utf8Encoder.encode(payloadText)
              const wasmRes = scanSecretBytesWithCoaxWasm(bytes)
              const tsRes = scanSecretBytesReferenceTs(bytes)
              if (
                wasmRes.clean !== tsRes.clean ||
                wasmRes.matchCount !== tsRes.matchCount ||
                wasmRes.firstKind !== tsRes.firstKind ||
                wasmRes.firstKindCode !== tsRes.firstKindCode ||
                wasmRes.firstOffset !== tsRes.firstOffset ||
                wasmRes.firstLength !== tsRes.firstLength
              ) {
                self.secretDifferentialMismatches += 1
              }

              if (self.plantBug && !expectClean) {
                // Harness-only simulation of a bypassed ATIF secret tripwire.
                self.secretLeakViolations += 1
              } else {
                const atifScan = scanAtifForSecrets(payloadText)
                if (wasmRes.clean !== expectClean || atifScan.ok !== expectClean) {
                  self.secretLeakViolations += 1
                }
              }
              return { op: action.op, ok: self.secretLeakViolations === 0 }
            }

            case "rankFuzzyPicker": {
              for (const cand of PICKER_CANDIDATES) {
                const wasmScore = scoreFuzzyWithCoaxWasm(action.query, cand, action.caseMode)
                const refScore = scoreFuzzyReferenceTs(action.query, cand, action.caseMode)
                if (wasmScore !== refScore) {
                  self.fuzzyDifferentialMismatches += 1
                }
                const wasmPos = matchPositionsFuzzyWithCoaxWasm(action.query, cand, action.caseMode)
                const refPos = matchPositionsFuzzyReferenceTs(action.query, cand, action.caseMode)
                if (JSON.stringify(wasmPos) !== JSON.stringify(refPos)) {
                  self.fuzzyDifferentialMismatches += 1
                }
              }

              const packed = packCandidatesUtf8(PICKER_CANDIDATES)
              const wasmRanked = rankFuzzyFlatWithCoaxWasm(
                action.query,
                packed.blob,
                packed.offsets,
                packed.lengths,
                { caseMode: action.caseMode, limit: action.limit }
              )
              const refRanked = rankFuzzyFlatReferenceTs(
                action.query,
                packed.blob,
                packed.offsets,
                packed.lengths,
                { caseMode: action.caseMode, limit: action.limit }
              )
              if (
                Array.from(wasmRanked.indices).join(",") !==
                  Array.from(refRanked.indices).join(",") ||
                Array.from(wasmRanked.scores).join(",") !== Array.from(refRanked.scores).join(",")
              ) {
                self.fuzzyDifferentialMismatches += 1
              }

              return { op: action.op, ok: self.fuzzyDifferentialMismatches === 0 }
            }
          }
        })
      )
    )
  }

  observe(): CoaxLeafTearSnapshot {
    return {
      completedOps: this.completedOps,
      wasmModuleIntegrityViolations: this.wasmModuleIntegrityViolations,
      ggufDifferentialMismatches: this.ggufDifferentialMismatches,
      ggufSafetyViolations: this.ggufSafetyViolations,
      secretDifferentialMismatches: this.secretDifferentialMismatches,
      secretLeakViolations: this.secretLeakViolations,
      fuzzyDifferentialMismatches: this.fuzzyDifferentialMismatches
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const coaxLeafHost = host<
  CoaxLeafKernelsTearHarness,
  CoaxLeafTearAction,
  CoaxLeafTearReply,
  CoaxLeafTearSnapshot
>({
  async open(ctx) {
    const h = new CoaxLeafKernelsTearHarness(
      ctx.seed,
      ctx.bug === "coax-leaf-kernel-preflight-desync"
    )
    await h.open()
    return h
  },
  act: (h, action) => h.act(action),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<CoaxLeafTearAction, CoaxLeafModelState, { kernels: typeof coaxLeafHost }>({
  id: "coax-leaf-kernels-differential",
  description:
    "Differential & adversarial MBT verification of freestanding #authority Coax Wasm leaf kernels (gguf-header, secret-scrub, fuzzy-kernel) against deterministic reference twins",
  bug: "coax-leaf-kernel-preflight-desync",
  maxSteps: 14,
  concurrency: 2,
  hosts: { kernels: coaxLeafHost },

  state: () => ({ stepSeq: 1 }),

  choices(): Choice<CoaxLeafTearAction>[] {
    return [
      choice({ op: "verifyWasmZeroImportsAndSizes" }, 3),
      choice({ op: "scanValidGguf", variant: "chat" }, 3),
      choice({ op: "scanValidGguf", variant: "vision_projector" }, 2),
      choice({ op: "scanValidGguf", variant: "lora_adapter" }, 2),
      choice({ op: "scanValidGguf", variant: "embedding" }, 2),
      choice({ op: "scanValidGguf", variant: "reranker" }, 2),
      choice({ op: "scanValidGguf", variant: "depth64_ok" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "array_depth_65_bomb" }, 6),
      choice({ op: "scanAdversarialGguf", variant: "need_more_bytes_range" }, 3),
      choice({ op: "scanAdversarialGguf", variant: "truncated_eof" }, 3),
      choice({ op: "scanAdversarialGguf", variant: "too_small_16" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "bad_magic" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "unsupported_v2" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "tensor_count_overflow" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "kv_count_overflow" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "string_len_overflow" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "key_len_overflow" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "array_elem_overflow" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "invalid_bool_byte" }, 2),
      choice({ op: "scanAdversarialGguf", variant: "invalid_value_type" }, 2),
      choice({ op: "scrubAtifPayload", variant: "clean_dev_prose" }, 4),
      choice({ op: "scrubAtifPayload", variant: "provider_sk_and_github" }, 6),
      choice({ op: "scrubAtifPayload", variant: "openagents_and_aws" }, 6),
      choice({ op: "scrubAtifPayload", variant: "pem_and_bearer" }, 4),
      choice({ op: "scrubAtifPayload", variant: "jwt_slack_google_gitlab" }, 4),
      choice({ op: "rankFuzzyPicker", query: "gguf !test", caseMode: "smart", limit: 5 }, 4),
      choice(
        { op: "rankFuzzyPicker", query: "^packages/ 'sidecars ts$", caseMode: "smart", limit: 4 },
        4
      ),
      choice(
        { op: "rankFuzzyPicker", query: "Kernel !^vendor/ !lock$", caseMode: "sensitive", limit: 5 },
        4
      ),
      choice(
        { op: "rankFuzzyPicker", query: "^README.md$", caseMode: "insensitive", limit: 3 },
        3
      ),
      choice(
        { op: "rankFuzzyPicker", query: "!'test coax", caseMode: "insensitive", limit: 5 },
        3
      )
    ]
  },

  act(w, action) {
    w.state.stepSeq += 1
    w.hosts.kernels.send(action)
  },

  check(w) {
    const snap = w.snapshots.kernels
    expect(
      snap.wasmModuleIntegrityViolations,
      "coax-wasm-zero-imports-and-reproducible-size"
    ).toEqual(0)
    expect(snap.ggufDifferentialMismatches, "coax-gguf-header-wasm-differential-parity").toEqual(0)
    expect(snap.ggufSafetyViolations, "coax-gguf-header-bounds-and-depth64-enforced").toEqual(0)
    expect(
      snap.secretDifferentialMismatches,
      "coax-secret-scrub-wasm-matches-reference-ts-bit-for-bit"
    ).toEqual(0)
    assert(
      snap.secretLeakViolations === 0,
      "coax-secret-scrub-blocks-atif-credentials-without-false-positives"
    )
    expect(
      snap.fuzzyDifferentialMismatches,
      "coax-fuzzy-ranker-wasm-matches-reference-ts-bit-for-bit"
    ).toEqual(0)
  }
})
