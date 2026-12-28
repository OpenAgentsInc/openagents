#!/usr/bin/env bun
/**
 * Live Apple M5 Max Benchmark Suite for Dragoon-Compact v6-2048ctx & Dragoon-Apply v4-2048ctx (#15072).
 *
 * Drives ephemeral `psionic-dragoon-serve` (`DG_MAX_SEQ=2048`) on `:18095` + warm `Zealot-Verify`
 * (`oa.zealot.verify.v3.4`) on `:8094`, and verifies Dragoon-Apply outputs with real `tsc` / `cc -fsyntax-only`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DRAGOON_URL = process.env.DRAGOON_URL ?? "http://127.0.0.1:18095";
const ZEALOT_URL = process.env.ZEALOT_URL ?? process.env.ZEALOT_96M_URL ?? "http://127.0.0.1:8094";
const ZEALOT_VERIFY_CARTRIDGE = process.env.ZEALOT_VERIFY_CARTRIDGE ?? "oa.zealot.verify.v3.4";
const outFlag = process.argv.slice(2).find((a) => a.startsWith("--out="))?.slice("--out=".length);
const widthFlag = process.argv.slice(2).find((a) => a.startsWith("--ffn-width="))?.slice("--ffn-width=".length);
const FFN_WIDTH: 1408 | 2816 = widthFlag === "2816" ? 2816 : 1408;
const posOut = process.argv.slice(2).find((a) => !a.startsWith("--"));
const OUT_PATH =
  outFlag ??
  posOut ??
  path.resolve(process.cwd(), "evals/zealot-gate/receipts/lane2-dragoon-v62-v43-bench.json");

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!;
}

interface CompactCase {
  readonly id: string;
  readonly kind: "vitest_fail" | "vitest_pass" | "rg";
  readonly goal: string;
  readonly expectStatus: "PASS" | "FAIL" | "ANY";
  readonly mustContain: readonly string[];
  readonly toolOutput: string;
}

const COMPACT_CASES: readonly CompactCase[] = [
  {
    id: "vitest-fail-1",
    kind: "vitest_fail",
    goal: "vitest run packages/agent/src/sidecars/zeratulZealotStack.test.ts",
    expectStatus: "FAIL",
    mustContain: ["AssertionError", "expected 5 to be 8"],
    toolOutput: [
      "✓ packages/agent/src/sidecars/catalog.pbt.test.ts (14 tests) 22ms",
      "× packages/agent/src/sidecars/zeratulZealotStack.test.ts > verifies v3.4c pack",
      "AssertionError: expected 5 to be 8",
      "    at packages/agent/src/sidecars/zeratulZealotStack.test.ts:94:18",
      "Test Files  1 failed | 1 passed (2)",
      "exit code 1",
    ].join("\n"),
  },
  {
    id: "vitest-fail-2",
    kind: "vitest_fail",
    goal: "vitest run apps/psionic-code/src/systemone/decisionGate.test.ts",
    expectStatus: "FAIL",
    mustContain: ["TypeError", "decisionGate.test.ts"],
    toolOutput: [
      " RUN  v5.1.2 /work/openagents",
      "✓ apps/psionic-code/src/systemone/manifest.test.ts (18 tests) 19ms",
      "× apps/psionic-code/src/systemone/decisionGate.test.ts > enforces Layer-1 dominance",
      "TypeError: Cannot read properties of undefined (reading 'verdict')",
      "    at apps/psionic-code/src/systemone/decisionGate.test.ts:211:12",
      "Test Files  1 failed | 1 passed (2)",
      "exit code 1",
    ].join("\n"),
  },
  {
    id: "vitest-pass-1",
    kind: "vitest_pass",
    goal: "vitest run packages/agent/src/sidecars/catalog.pbt.test.ts",
    expectStatus: "PASS",
    mustContain: ["passed"],
    toolOutput: [
      " RUN  v5.1.2 /work/openagents/packages/agent",
      " ✓ src/sidecars/catalog.pbt.test.ts (5 tests) 7ms",
      " Test Files  1 passed (1)",
      "      Tests  5 passed (5)",
      "exit=0",
    ].join("\n"),
  },
  {
    id: "vitest-pass-2",
    kind: "vitest_pass",
    goal: "vitest run evals/zealot-gate/gym/server.test.ts",
    expectStatus: "PASS",
    mustContain: ["passed"],
    toolOutput: [
      " RUN  v5.1.2 /work/openagents",
      " ✓ evals/zealot-gate/gym/server.test.ts (11 tests) 3007ms",
      " Test Files  1 passed (1)",
      "      Tests  11 passed (11)",
      "exit=0",
    ].join("\n"),
  },
  {
    id: "rg-1",
    kind: "rg",
    goal: "rg -n 'export function' packages/agent/src/sidecars/zeratulZealotStack.ts",
    expectStatus: "ANY",
    mustContain: ["zeratulZealotStack.ts", "buildLoopbackZealotBaseUrl"],
    toolOutput: [
      "packages/agent/src/sidecars/zeratulZealotStack.ts:111:export function buildLoopbackZealotBaseUrl(port: number = DEFAULT_ZEALOT_GATE_PORT): string {",
      "packages/agent/src/sidecars/zeratulZealotStack.ts:253:export function resolveExistingZealotCartridgePath(",
      "packages/agent/src/sidecars/zeratulZealotStack.ts:292:export function inspectZeratulZealotStackOnDisk(opts: {",
    ].join("\n"),
  },
  {
    id: "rg-2",
    kind: "rg",
    goal: "rg -n 'DG_MAX_SEQ' psionic/platform/dragoon-model.h",
    expectStatus: "ANY",
    mustContain: ["dragoon-model.h", "DG_MAX_SEQ"],
    toolOutput: [
      "psionic/platform/dragoon-model.h:44:#define DG_MAX_SEQ    2048",
      "psionic/platform/dragoon-model.h:1000:    float     cos_tab[DG_MAX_SEQ][DG_HEAD_DIM / 2];",
      "psionic/platform/dragoon-model.h:1031:    size_t kv_elems = (size_t)DG_N_LAYERS * DG_MAX_SEQ * DG_KV_DIM;",
    ].join("\n"),
  },
  {
    id: "vitest-fail-3",
    kind: "vitest_fail",
    goal: "vitest run packages/shared/src/testing/tearStorageGate.test.ts",
    expectStatus: "FAIL",
    mustContain: ["AssertionError", "tearStorageGate.test.ts"],
    toolOutput: [
      "✓ packages/shared/src/testing/clock.test.ts (8 tests) 5ms",
      "× packages/shared/src/testing/tearStorageGate.test.ts > fails closed on leaked timer",
      "AssertionError: expected 0 leaked timers, got 1",
      "    at packages/shared/src/testing/tearStorageGate.test.ts:67:9",
      "Test Files  1 failed | 1 passed (2)",
      "exit code 1",
    ].join("\n"),
  },
  {
    id: "rg-3-long-2048ctx",
    kind: "rg",
    goal: "rg -n 'FE_CARD_KL|ZQ8L0001' psionic/platform/",
    expectStatus: "ANY",
    mustContain: ["zealot-gate-serve.c", "ZQ8L0001"],
    toolOutput: [
      ...Array.from(
        { length: 45 },
        (_, i) =>
          `psionic/platform/zealot-gate-serve.c:${100 + i * 10}:    /* routine buffer init line ${i} for standard model header check */`,
      ),
      "psionic/platform/zealot-gate-serve.c:364:    if (memcmp(m->mmap_base, \"ZQ8L0001\", 8) == 0) {",
      "psionic/platform/zealot-gate-serve.c:372:        memcpy(m->hdr.magic, \"ZQ8L0001\", 8);",
      "exit=0",
    ].join("\n"),
  },
];

interface ApplyCase {
  readonly id: string;
  readonly lang: "ts" | "c";
  readonly goal: string;
  readonly originalFile: string;
  readonly editSketch: string;
  readonly mustContain: readonly string[];
  readonly mustNotContain?: readonly string[];
}

const APPLY_CASES: readonly ApplyCase[] = [
  {
    id: "ts-01-clamp",
    lang: "ts",
    goal: "Clamp x between lo and hi inclusive",
    originalFile: [
      "export function clamp(x: number, lo: number, hi: number): number {",
      "  return Math.min(hi, x);",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      "export function clamp(x: number, lo: number, hi: number): number {",
      "-  return Math.min(hi, x);",
      "+  return Math.max(lo, Math.min(hi, x));",
      "}",
    ].join("\n"),
    mustContain: ["Math.max(lo, Math.min(hi, x))"],
  },
  {
    id: "ts-02-default-port",
    lang: "ts",
    goal: "Change default port from 8094 to 18094",
    originalFile: [
      "export const DEFAULT_PORT = 8094;",
      "export function buildUrl(port: number = DEFAULT_PORT): string {",
      "  return `http://127.0.0.1:${port}`;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      "-export const DEFAULT_PORT = 8094;",
      "+export const DEFAULT_PORT = 18094;",
      " export function buildUrl(port: number = DEFAULT_PORT): string {",
    ].join("\n"),
    mustContain: ["DEFAULT_PORT = 18094"],
  },
  {
    id: "ts-03-empty-guard",
    lang: "ts",
    goal: "Return 0 when array is empty",
    originalFile: [
      "export function mean(xs: readonly number[]): number {",
      "  let sum = 0;",
      "  for (const x of xs) sum += x;",
      "  return sum / xs.length;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " export function mean(xs: readonly number[]): number {",
      "+  if (xs.length === 0) return 0;",
      "   let sum = 0;",
    ].join("\n"),
    mustContain: ["if (xs.length === 0) return 0"],
  },
  {
    id: "ts-04-timeout",
    lang: "ts",
    goal: "Increase timeoutMs default from 5000 to 15000",
    originalFile: [
      "export interface ProbeOpts {",
      "  readonly url: string;",
      "  readonly timeoutMs?: number;",
      "}",
      "export function resolveTimeout(opts: ProbeOpts): number {",
      "  return opts.timeoutMs ?? 5000;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " export function resolveTimeout(opts: ProbeOpts): number {",
      "-  return opts.timeoutMs ?? 5000;",
      "+  return opts.timeoutMs ?? 15000;",
      " }",
    ].join("\n"),
    mustContain: ["opts.timeoutMs ?? 15000"],
  },
  {
    id: "ts-05-trim-prefix",
    lang: "ts",
    goal: "Normalize underscores to hyphens before matching",
    originalFile: [
      "export function normalizeCartridge(id: string): string {",
      "  return id.trim().toLowerCase();",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " export function normalizeCartridge(id: string): string {",
      '-  return id.trim().toLowerCase();',
      '+  return id.trim().toLowerCase().replace(/_/g, "-");',
      " }",
    ].join("\n"),
    mustContain: ['replace(/_/g, "-")'],
  },
  {
    id: "ts-06-add-field",
    lang: "ts",
    goal: "Add verified boolean field to Receipt interface",
    originalFile: [
      "export interface Receipt {",
      "  readonly id: string;",
      "  readonly bytes: number;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " export interface Receipt {",
      "   readonly id: string;",
      "   readonly bytes: number;",
      "+  readonly verified: boolean;",
      " }",
    ].join("\n"),
    mustContain: ["readonly verified: boolean"],
  },
  {
    id: "c-01-max-seq",
    lang: "c",
    goal: "Bump DG_MAX_SEQ from 1536 to 2048",
    originalFile: [
      "#include <stdint.h>",
      "#define DG_MAX_SEQ 1536",
      "int clamp_seq(int n) {",
      "    return n > DG_MAX_SEQ ? DG_MAX_SEQ : n;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " #include <stdint.h>",
      "-#define DG_MAX_SEQ 1536",
      "+#define DG_MAX_SEQ 2048",
      " int clamp_seq(int n) {",
    ].join("\n"),
    mustContain: ["#define DG_MAX_SEQ 2048"],
  },
  {
    id: "c-02-null-check",
    lang: "c",
    goal: "Guard against NULL pointer in sum_i32",
    originalFile: [
      "#include <stddef.h>",
      "#include <stdint.h>",
      "int64_t sum_i32(const int32_t *a, size_t n) {",
      "    int64_t s = 0;",
      "    for (size_t i = 0; i < n; i++) s += a[i];",
      "    return s;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " int64_t sum_i32(const int32_t *a, size_t n) {",
      "+    if (!a) return 0;",
      "     int64_t s = 0;",
    ].join("\n"),
    mustContain: ["if (!a) return 0"],
  },
  {
    id: "c-03-stride",
    lang: "c",
    goal: "Change overlap from 128 to 256",
    originalFile: [
      "#define CHUNK_TOK 2048",
      "#define CHUNK_OVERLAP 128",
      "int chunk_stride(void) {",
      "    return CHUNK_TOK - CHUNK_OVERLAP;",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " #define CHUNK_TOK 2048",
      "-#define CHUNK_OVERLAP 128",
      "+#define CHUNK_OVERLAP 256",
      " int chunk_stride(void) {",
    ].join("\n"),
    mustContain: ["#define CHUNK_OVERLAP 256"],
  },
  {
    id: "c-04-epsilon",
    lang: "c",
    goal: "Use 1e-6f instead of 1e-5f in rms_inv",
    originalFile: [
      "#include <math.h>",
      "float rms_inv(float mean_sq) {",
      "    return 1.0f / sqrtf(mean_sq + 1e-5f);",
      "}",
      "",
    ].join("\n"),
    editSketch: [
      " float rms_inv(float mean_sq) {",
      "-    return 1.0f / sqrtf(mean_sq + 1e-5f);",
      "+    return 1.0f / sqrtf(mean_sq + 1e-6f);",
      " }",
    ].join("\n"),
    mustContain: ["1e-6f"],
  },
];

async function verifyWithZealot(goal: string, output: string): Promise<{ label: string; confidence: number }> {
  const res = await fetch(`${ZEALOT_URL}/v1/zealot/cartridge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      cartridge: ZEALOT_VERIFY_CARTRIDGE,
      query: goal,
      text: output,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = (await res.json()) as { label?: string; confidence?: number };
  return { label: j.label ?? "UNKNOWN", confidence: j.confidence ?? 0 };
}

function checkCompiles(lang: "ts" | "c", code: string, tmpDir: string, id: string): { ok: boolean; err?: string } {
  if (lang === "c") {
    const fp = path.join(tmpDir, `${id}.c`);
    fs.writeFileSync(fp, code);
    try {
      execFileSync("cc", ["-std=c11", "-fsyntax-only", fp], { stdio: "pipe", timeout: 10_000 });
      return { ok: true };
    } catch (e: unknown) {
      const err = e as { stderr?: Buffer };
      return { ok: false, err: err.stderr?.toString("utf8").slice(0, 200) };
    }
  } else {
    const fp = path.join(tmpDir, `${id}.ts`);
    fs.writeFileSync(fp, code);
    const localTsc = path.resolve(process.cwd(), "node_modules/.bin/tsc");
    const tscArgs = ["--noEmit", "--skipLibCheck", "--typeRoots", tmpDir, "--target", "ES2022", "--module", "ESNext", "--strict", fp];
    try {
      if (fs.existsSync(localTsc)) {
        execFileSync(localTsc, tscArgs, { stdio: "pipe", timeout: 15_000 });
      } else {
        execFileSync("pnpm", ["exec", "tsc", ...tscArgs], { stdio: "pipe", timeout: 15_000 });
      }
      return { ok: true };
    } catch (e: unknown) {
      const err = e as { stdout?: Buffer; stderr?: Buffer };
      return {
        ok: false,
        err: (err.stdout?.toString("utf8") || err.stderr?.toString("utf8") || "tsc failed").slice(0, 200),
      };
    }
  }
}

function detectFabricatedPaths(raw: string, compacted: string): string[] {
  const pathRe = /\b(?:packages|apps|evals|psionic|src|tests)\/[A-Za-z0-9_./-]+\.[a-z]{1,4}\b/g;
  const outPaths = new Set(compacted.match(pathRe) ?? []);
  const bad: string[] = [];
  for (const p of outPaths) {
    if (!raw.includes(p)) bad.push(p);
  }
  return bad;
}

async function main() {
  const healthRes = await fetch(`${DRAGOON_URL}/health`, { signal: AbortSignal.timeout(5_000) });
  const health = (await healthRes.json()) as Record<string, unknown>;

  // 1. Benchmark Dragoon-Compact v6-2048ctx (ffnWidth=1408)
  const compactLats: number[] = [];
  const compactRows: Array<Record<string, unknown>> = [];
  let verifyAgreed = 0;
  let zeroHallucinationCount = 0;
  let statusPolarityErrors = 0;

  for (const c of COMPACT_CASES) {
    const res = await fetch(`${DRAGOON_URL}/v1/dragoon/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal: c.goal, toolOutput: c.toolOutput, ffnWidth: FFN_WIDTH }),
      signal: AbortSignal.timeout(60_000),
    });
    const j = (await res.json()) as {
      compacted: string;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
      tokPerSec: number;
      hallucinatedDropped?: number;
    };
    compactLats.push(j.latencyMs);

    const rawVerify = await verifyWithZealot(c.goal, c.toolOutput);
    const compVerify = await verifyWithZealot(c.goal, j.compacted);
    const agreed = rawVerify.label === compVerify.label;
    if (agreed) verifyAgreed++;

    const fabricatedPaths = detectFabricatedPaths(c.toolOutput + "\n" + c.goal, j.compacted);
    const missingRequired = c.mustContain.filter((s) => !j.compacted.includes(s));
    const wrongPolarity =
      (c.expectStatus === "FAIL" && /STATUS:\s*PASS/i.test(j.compacted)) ||
      (c.expectStatus === "PASS" && /STATUS:\s*FAIL/i.test(j.compacted));
    if (wrongPolarity) statusPolarityErrors++;

    const halluFree = fabricatedPaths.length === 0 && (j.hallucinatedDropped ?? 0) === 0 && !wrongPolarity;
    if (halluFree) zeroHallucinationCount++;

    compactRows.push({
      id: c.id,
      kind: c.kind,
      inputTokens: j.inputTokens,
      outputTokens: j.outputTokens,
      latencyMs: j.latencyMs,
      tokPerSec: j.tokPerSec,
      hallucinatedDropped: j.hallucinatedDropped ?? 0,
      fabricatedPaths,
      wrongPolarity,
      missingRequired,
      rawVerifyLabel: rawVerify.label,
      compactedVerifyLabel: compVerify.label,
      verifyAgreed: agreed,
      preview: j.compacted.slice(0, 220),
    });
  }
  compactLats.sort((a, b) => a - b);

  // 2. Benchmark Dragoon-Apply v4-2048ctx (ffnWidth=1408) with real tsc + cc -fsyntax-only
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dragoon-apply-bench-"));
  const applyTokPerSec: number[] = [];
  const applyLats: number[] = [];
  const applyRows: Array<Record<string, unknown>> = [];
  let applyCleanPassed = 0;

  try {
    for (const c of APPLY_CASES) {
      const res = await fetch(`${DRAGOON_URL}/v1/dragoon/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file: c.lang === "ts" ? `${c.id}.ts` : `${c.id}.c`,
          language: c.lang === "ts" ? "typescript" : "c",
          goal: c.goal,
          originalFile: c.originalFile,
          editSketch: c.editSketch,
          ffnWidth: FFN_WIDTH,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const j = (await res.json()) as {
        merged: string;
        inputTokens: number;
        outputTokens: number;
        latencyMs: number;
        tokPerSec: number;
      };
      applyTokPerSec.push(j.tokPerSec);
      applyLats.push(j.latencyMs);

      const comp = checkCompiles(c.lang, j.merged, tmpDir, c.id);
      const hasAll = c.mustContain.every((s) => j.merged.includes(s));
      const noEllipsisLeak = !j.merged.includes("// ... existing code ...");
      const passed = comp.ok && hasAll && noEllipsisLeak;
      if (passed) applyCleanPassed++;

      applyRows.push({
        id: c.id,
        lang: c.lang,
        inputTokens: j.inputTokens,
        outputTokens: j.outputTokens,
        latencyMs: j.latencyMs,
        tokPerSec: j.tokPerSec,
        compiles: comp.ok,
        compileErr: comp.err ?? null,
        hasAllExpectedTokens: hasAll,
        noEllipsisLeak,
        passed,
        mergedPreview: j.merged.slice(0, 220),
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  applyTokPerSec.sort((a, b) => a - b);
  applyLats.sort((a, b) => a - b);

  const receipt = {
    schemaVersion: "zealot.lane1.dragoon-2048-bench.v1",
    generatedAt: new Date().toISOString(),
    dragoonHealth: health,
    compactV6: {
      cases: COMPACT_CASES.length,
      p50LatencyMs: Number(pct(compactLats, 0.5).toFixed(2)),
      p99LatencyMs: Number(pct(compactLats, 0.99).toFixed(2)),
      under80msTargetMet: pct(compactLats, 0.5) < 80,
      zealotVerifyRetention: Number((verifyAgreed / COMPACT_CASES.length).toFixed(4)),
      verifyRetentionTargetMet: verifyAgreed / COMPACT_CASES.length >= 0.95,
      zeroHallucinationCases: zeroHallucinationCount,
      statusPolarityErrors,
      quarantineRecommended:
        statusPolarityErrors > 0 ||
        zeroHallucinationCount < COMPACT_CASES.length ||
        verifyAgreed / COMPACT_CASES.length < 0.95 ||
        pct(compactLats, 0.5) >= 80,
      rows: compactRows,
    },
    applyV4: {
      cases: APPLY_CASES.length,
      cleanCompileAndSemanticPassCount: applyCleanPassed,
      cleanAccuracy: Number((applyCleanPassed / APPLY_CASES.length).toFixed(4)),
      accuracyTargetMet: applyCleanPassed / APPLY_CASES.length >= 0.9,
      p50TokPerSec: Number(pct(applyTokPerSec, 0.5).toFixed(1)),
      p50LatencyMs: Number(pct(applyLats, 0.5).toFixed(2)),
      tokPerSecTargetMet: pct(applyTokPerSec, 0.5) >= 500,
      rows: applyRows,
    },
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log(
    JSON.stringify(
      {
        compactV6: { ...receipt.compactV6, rows: undefined },
        applyV4: { ...receipt.applyV4, rows: undefined },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
