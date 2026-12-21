// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14966)
/**
 * `@anomaly/tear/pbt` Differential Property-Based & Unit Verification Suite for `#14966`:
 *
 * Verifies 100% bit-exact parity between the compiled freestanding zero-import `#authority`
 * Coax Wasm leaf kernels and their deterministic TypeScript reference twins across:
 *   1. `secret-scrub` (`scanSecretBytesWithCoaxWasm` === `scanSecretBytesReferenceTs`,
 *      plus `scanAtifForSecrets` integration and browser/local-psionic purity)
 *   2. `fuzzy-kernel` (`scoreFuzzyWithCoaxWasm` === `scoreFuzzyReferenceTs`,
 *      `matchPositionsFuzzyWithCoaxWasm` === `matchPositionsFuzzyReferenceTs`,
 *      `rankFuzzyFlatWithCoaxWasm` === `rankFuzzyFlatReferenceTs`, and `coaxFuzzyRank`)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import * as Shared from "../src/index.ts"
import { scanAtifForSecrets } from "../src/atif-traces.ts"
import {
  FUZZY_KERNEL_WASM_BYTE_LENGTH,
  FUZZY_KERNEL_WASM_SHA256,
  FUZZY_NO_MATCH,
  coaxFuzzyMatchPositions,
  coaxFuzzyRank,
  coaxFuzzyScore,
  getFuzzyKernelWasmBytes,
  matchPositionsFuzzyReferenceTs,
  matchPositionsFuzzyWithCoaxWasm,
  packCandidatesUtf8,
  rankFuzzyFlatReferenceTs,
  rankFuzzyFlatWithCoaxWasm,
  scoreFuzzyReferenceTs,
  scoreFuzzyWithCoaxWasm,
  type CoaxFuzzyCaseMode
} from "../src/search/coaxFuzzyRanker.ts"
import {
  SECRET_SCRUB_WASM_BYTE_LENGTH,
  SECRET_SCRUB_WASM_SHA256,
  getSecretScrubWasmBytes,
  scanSecretBytesReferenceTs,
  scanSecretBytesWithCoax,
  scanSecretBytesWithCoaxWasm,
  scanSecretTextWithCoax
} from "../src/security/coaxSecretScrub.ts"

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(TEST_DIR, "../../..")
const utf8Encoder = new TextEncoder()

// ---------------------------------------------------------------------------
// Generators for Randomized Differential Property Tests
// ---------------------------------------------------------------------------

const safeChunkGen: Gen<string> = gen.constantFrom(
  " ",
  "\n",
  "/",
  ":",
  "=",
  "\"",
  ",",
  "task-1",
  "disk-space",
  "ask-user",
  "mask-id",
  "desk-top",
  "oa_short",
  "AKIA123",
  "Bearer [REDACTED]",
  "-----BEGIN CERTIFICATE-----",
  "packages/shared/src/index.ts",
  "status=200"
)

const secretTokenGen: Gen<string> = gen.constantFrom(
  "sk-proj-0123456789abcdefABCDEF012345",
  "sk-svcacct-0123456789abcdefABCDEF012345",
  "ghp_0123456789abcdefABCDEF0123456789ab",
  "gho_0123456789abcdefABCDEF0123456789ab",
  "github_pat_11ABCDEFG0123456789abcdef_0123456789",
  "AKIAIOSFODNN7EXAMPLE",
  "ASIAIOSFODNN7EXAMPLE",
  "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe",
  "xoxb-123456789012-abcdefABCDEF",
  "xoxp-123456789012-abcdefABCDEF",
  "oa_pat_live_0123456789abcdef",
  "oak_live.0123456789abcdef",
  "smct_live_0123456789abcdef",
  "glpat-0123456789abcdefABCDEF",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_token_payload",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
  `nsec1${"q".repeat(52)}`,
  `xprv${"9".repeat(64)}`
)

const mixedSecretBufferGen: Gen<Uint8Array> = gen
  .array(
    gen.frequency([
      [6, safeChunkGen],
      [3, secretTokenGen]
    ]),
    { minLength: 0, maxLength: 10 }
  )
  .map((parts) => utf8Encoder.encode(parts.join(" ")))

const fuzzyAtomGen: Gen<string> = gen.constantFrom(
  "gguf",
  "Kernel",
  "src",
  "ts",
  "shared",
  "agent",
  "test",
  "README.md",
  "coax",
  "scrub",
  "fuzzy",
  "a",
  "Z"
)

const fuzzyTermGen: Gen<string> = gen
  .tuple(
    gen.constantFrom(
      "plain",
      "exact",
      "prefix",
      "suffix",
      "whole",
      "neg_exact",
      "neg_fuzzy",
      "neg_prefix",
      "neg_suffix",
      "neg_whole"
    ),
    fuzzyAtomGen
  )
  .map(([mod, atom]) => {
    switch (mod) {
      case "plain":
        return atom
      case "exact":
        return `'${atom}`
      case "prefix":
        return `^${atom}`
      case "suffix":
        return `${atom}$`
      case "whole":
        return `^${atom}$`
      case "neg_exact":
        return `!${atom}`
      case "neg_fuzzy":
        return `!'${atom}`
      case "neg_prefix":
        return `!^${atom}`
      case "neg_suffix":
        return `!${atom}$`
      case "neg_whole":
        return `!^${atom}$`
    }
  })

const fuzzyQueryGen: Gen<string> = gen
  .array(fuzzyTermGen, { minLength: 0, maxLength: 5 })
  .map((terms) => terms.join(" "))

const fuzzyCandidateGen: Gen<string> = gen
  .tuple(
    gen.constantFrom("packages/shared/src/", "packages/agent/src/", "apps/psionic-code/", ""),
    gen.constantFrom(
      "ggufHeaderKernel.ts",
      "coaxSecretScrub.ts",
      "coaxFuzzyRanker.ts",
      "gguf-inspector.test.ts",
      "README.md",
      "localPsionic.ts"
    )
  )
  .map(([dir, file]) => `${dir}${file}`)

const caseModeGen: Gen<CoaxFuzzyCaseMode> = gen.constantFrom("smart", "sensitive", "insensitive")

describe("#14966 — Coax Wasm Leaf Kernels (@openagentsinc/shared)", () => {
  it("verifies zero Wasm imports, exact SHA-256 digests, barrel exports, and browser/local-psionic purity", () => {
    const scrubBytes = getSecretScrubWasmBytes()
    expect(scrubBytes.byteLength).toBe(SECRET_SCRUB_WASM_BYTE_LENGTH)
    expect(crypto.createHash("sha256").update(scrubBytes).digest("hex")).toBe(
      SECRET_SCRUB_WASM_SHA256
    )
    const scrubMod = new WebAssembly.Module(scrubBytes as BufferSource)
    expect(WebAssembly.Module.imports(scrubMod)).toEqual([])

    const fuzzyBytes = getFuzzyKernelWasmBytes()
    expect(fuzzyBytes.byteLength).toBe(FUZZY_KERNEL_WASM_BYTE_LENGTH)
    expect(crypto.createHash("sha256").update(fuzzyBytes).digest("hex")).toBe(
      FUZZY_KERNEL_WASM_SHA256
    )
    const fuzzyMod = new WebAssembly.Module(fuzzyBytes as BufferSource)
    expect(WebAssembly.Module.imports(fuzzyMod)).toEqual([])

    expect(Shared.scanSecretBytesWithCoax).toBe(scanSecretBytesWithCoax)
    expect(Shared.scanSecretTextWithCoax).toBe(scanSecretTextWithCoax)
    expect(Shared.coaxFuzzyScore).toBe(coaxFuzzyScore)
    expect(Shared.coaxFuzzyMatchPositions).toBe(coaxFuzzyMatchPositions)
    expect(Shared.coaxFuzzyRank).toBe(coaxFuzzyRank)

    for (const rel of ["security/coaxSecretScrub.ts", "search/coaxFuzzyRanker.ts"]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, "packages/shared/src", rel), "utf8")
      expect(src).not.toMatch(/from\s+["']node:/)
      expect(src).not.toMatch(/\bBuffer\./)
    }
  })

  propTest(
    "secret-scrub Wasm matches reference TypeScript twin bit-for-bit across generated clean & secret buffers",
    property(mixedSecretBufferGen, (buf, cx) => {
      const wasmRes = scanSecretBytesWithCoaxWasm(buf)
      const refRes = scanSecretBytesReferenceTs(buf)
      cx.collect(wasmRes.clean ? "clean" : `secret:${wasmRes.firstKind}`)
      expect(wasmRes).toEqual(refRes)
      if (!wasmRes.clean) {
        const text = new TextDecoder().decode(buf)
        expect(scanAtifForSecrets(text).ok).toBe(false)
      }
    })
  )

  propTest(
    "fuzzy-kernel Wasm matches reference TypeScript twin bit-for-bit on score, positions, and flat top-K ranking",
    property(
      fuzzyQueryGen,
      gen.array(fuzzyCandidateGen, { minLength: 1, maxLength: 8 }),
      caseModeGen,
      gen.int({ min: 1, max: 6 }),
      (query, candidates, caseMode, limit, cx) => {
        for (const cand of candidates) {
          const wScore = scoreFuzzyWithCoaxWasm(query, cand, caseMode)
          const rScore = scoreFuzzyReferenceTs(query, cand, caseMode)
          expect(wScore).toBe(rScore)

          const wPos = matchPositionsFuzzyWithCoaxWasm(query, cand, caseMode)
          const rPos = matchPositionsFuzzyReferenceTs(query, cand, caseMode)
          expect(wPos).toEqual(rPos)
        }

        const packed = packCandidatesUtf8(candidates)
        const wRank = rankFuzzyFlatWithCoaxWasm(query, packed.blob, packed.offsets, packed.lengths, {
          caseMode,
          limit
        })
        const rRank = rankFuzzyFlatReferenceTs(query, packed.blob, packed.offsets, packed.lengths, {
          caseMode,
          limit
        })
        cx.collect(wRank.indices.length > 0 ? `hits:${caseMode}` : `empty:${caseMode}`)
        expect(Array.from(wRank.indices)).toEqual(Array.from(rRank.indices))
        expect(Array.from(wRank.scores)).toEqual(Array.from(rRank.scores))
      }
    )
  )

  it("ranks picker items with CamelCase, path-separator, prefix, exact, and negated fzf syntax", () => {
    const items = [
      { id: 1, path: "packages/agent/tests/gguf-inspector.test.ts" },
      { id: 2, path: "packages/agent/src/sidecars/ggufHeaderKernel.ts" },
      { id: 3, path: "packages/shared/src/security/coaxSecretScrub.ts" },
      { id: 4, path: "README.md" }
    ]

    const hits = coaxFuzzyRank("gguf Kernel !test", items, (x) => x.path, {
      caseMode: "smart",
      includePositions: true,
      limit: 3
    })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.item.id).toBe(2)
    expect(hits[0]?.score).toBeGreaterThan(0)
    expect(hits[0]?.positions?.length).toBeGreaterThan(0)

    // Smart case: uppercase 'K' in query requires uppercase 'K' in target
    expect(coaxFuzzyScore("Kernel", "ggufheaderkernel.ts", "smart")).toBe(FUZZY_NO_MATCH)
    expect(coaxFuzzyScore("Kernel", "ggufheaderkernel.ts", "insensitive")).toBeGreaterThan(0)
    expect(coaxFuzzyScore("^README.md$", "README.md", "sensitive")).toBeGreaterThan(0)
  })
})
