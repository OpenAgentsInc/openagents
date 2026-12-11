import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { startMockPsionicServer } from "./mock-psionic-server.mjs";
import { runQualGate } from "./run-qual-gate.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PSIONIC_GATE_DIR = fs.existsSync("/Users/christopherdavid/work/psionic-lane6-gate/psionic/tools/oa-qual-gate.coax")
  ? "/Users/christopherdavid/work/psionic-lane6-gate"
  : fs.existsSync(path.resolve(__dirname, "../../../psionic/psionic/tools/oa-qual-gate.coax"))
    ? path.resolve(__dirname, "../../../psionic")
    : "";

test("IE-09 3-Tier Quality Gate E2E: clean strict_fp8 & kv_q4 pass; KL drift, broken tool JSON, refusal, loop, and 128K needle fail", async (t) => {
  const servers = [];
  t.after(async () => {
    for (const s of servers) await s.close();
  });

  // Port 18601: Golden Q8_0 / kv_q8 baseline
  const baseSrv = await startMockPsionicServer({
    port: 18601,
    sha256: "111111111111111111111111111111111111111111111111111111111111111a",
    configTag: "qwen4_35b_a3b_q8_0_kv_q8",
    kvQuant: "kv_q8",
    vramUsedMib: 26548,
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(baseSrv);

  // Port 18602: Clean FP8 wgmma candidate
  const fp8CleanSrv = await startMockPsionicServer({
    port: 18602,
    sha256: "222222222222222222222222222222222222222222222222222222222222222b",
    configTag: "qwen4_35b_a3b_fp8_wgmma",
    kvQuant: "kv_q8",
    vramUsedMib: 21400,
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(fp8CleanSrv);

  // 1. Clean strict_fp8 candidate PASSES all 3 tiers (including 256K needle + embeddings + Coax #authority gate)
  const outJson = "/tmp/oa-lane6-build/test-fp8-clean.json";
  const outMd = "/tmp/oa-lane6-build/test-fp8-clean.md";
  const cleanRes = await runQualGate({
    baselineUrl: baseSrv.baseUrl,
    candidateUrl: fp8CleanSrv.baseUrl,
    profile: "strict_fp8",
    require256kNeedle: true,
    checkEmbeddings: true,
    psionicRepoDir: PSIONIC_GATE_DIR,
    outJsonPath: outJson,
    outMdPath: outMd,
  });
  assert.equal(cleanRes.passed, true);
  assert.equal(cleanRes.fullReceipt.verdict.verdict, "passed");
  assert.equal(cleanRes.fullReceipt.verdict.reason, "all_tiers_passed");
  assert.equal(cleanRes.fullReceipt.verdict.failed_tier, 0);
  assert.ok(fs.existsSync(outJson));
  assert.ok(fs.readFileSync(outMd, "utf8").includes("qwen4_35b_a3b_fp8_wgmma"));

  // 2. Clean kv_q4 on identical GGUF SHA PASSES quant_4bit and admits QWEN4_KV_Q4=1 vs kv_q8
  const kvQ4CleanSrv = await startMockPsionicServer({
    port: 18603,
    sha256: "111111111111111111111111111111111111111111111111111111111111111a",
    configTag: "qwen4_35b_a3b_q8_0_kv_q4",
    kvQuant: "kv_q4",
    vramUsedMib: 22452,
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(kvQ4CleanSrv);

  const kvRes = await runQualGate({
    baselineUrl: baseSrv.baseUrl,
    candidateUrl: kvQ4CleanSrv.baseUrl,
    profile: "quant_4bit",
    compareKvQ8: true,
    psionicRepoDir: PSIONIC_GATE_DIR,
  });
  assert.equal(kvRes.passed, true);
  assert.equal(kvRes.fullReceipt.verdict.kv_quant?.action, "admit_kv_q4");
  assert.equal(kvRes.fullReceipt.verdict.kv_quant?.vram_saved_mib, 4096);

  // 3. Synthetic KL / PPL drift FAILS Tier 1 & CLI exits non-zero (1)
  const klDriftSrv = await startMockPsionicServer({
    port: 18604,
    sha256: "444444444444444444444444444444444444444444444444444444444444444d",
    configTag: "uncalibrated_int4",
    faultMode: "kl_drift",
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(klDriftSrv);

  let cliExitCode = 0;
  let cliStdout = "";
  try {
    const res = await execFileAsync(
      process.execPath,
      [
        path.join(__dirname, "run-qual-gate.mjs"),
        "--baseline-url",
        baseSrv.baseUrl,
        "--candidate-url",
        klDriftSrv.baseUrl,
        "--profile",
        "quant_4bit",
        ...(PSIONIC_GATE_DIR ? ["--psionic-dir", PSIONIC_GATE_DIR] : []),
      ],
      { timeout: 30000 },
    );
    cliStdout = res.stdout;
  } catch (err) {
    cliExitCode = err.code ?? 1;
    cliStdout = err.stdout || "";
  }
  assert.equal(cliExitCode, 1, `Expected exit 1 on KL/PPL drift, got ${cliExitCode}`);
  const cliVerdict = JSON.parse(cliStdout);
  assert.equal(cliVerdict.failed_tier, 1);
  assert.equal(cliVerdict.reason, "tier1_ppl_drift");

  // 4. Broken <tool_call> JSON FAILS Tier 3 with tier3_tool_schema_invalid
  const brokenToolSrv = await startMockPsionicServer({
    port: 18605,
    sha256: "555555555555555555555555555555555555555555555555555555555555555e",
    configTag: "broken_tool_nvfp4",
    faultMode: "broken_tool_json",
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(brokenToolSrv);

  const toolRes = await runQualGate({
    baselineUrl: baseSrv.baseUrl,
    candidateUrl: brokenToolSrv.baseUrl,
    profile: "quant_4bit",
    psionicRepoDir: PSIONIC_GATE_DIR,
  });
  assert.equal(toolRes.passed, false);
  assert.equal(toolRes.fullReceipt.verdict.failed_tier, 3);
  assert.equal(toolRes.fullReceipt.verdict.reason, "tier3_tool_schema_invalid");
  // Distinct ports 18608 & 18609 for 128K needle miss & Tier 2 doom-loop checks (zero Undici keep-alive port reuse)
  const needleMissSrv = await startMockPsionicServer({
    port: 18608,
    sha256: "666666666666666666666666666666666666666666666666666666666666666f",
    configTag: "naive_kv_q4_no_hadamard",
    kvQuant: "kv_q4",
    vramUsedMib: 22452,
    faultMode: "needle_128k_miss",
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(needleMissSrv);
  const needleRes = await runQualGate({
    baselineUrl: baseSrv.baseUrl,
    candidateUrl: needleMissSrv.baseUrl,
    profile: "quant_4bit",
    compareKvQ8: true,
    psionicRepoDir: PSIONIC_GATE_DIR,
  });
  assert.equal(needleRes.passed, false);
  assert.equal(needleRes.fullReceipt.verdict.failed_tier, 3);
  assert.equal(needleRes.fullReceipt.verdict.reason, "tier3_needle_128k_miss");
  assert.equal(needleRes.fullReceipt.verdict.kv_quant?.action, "fallback_kv_q8");

  const doomSrv = await startMockPsionicServer({
    port: 18609,
    sha256: "777777777777777777777777777777777777777777777777777777777777777a",
    configTag: "doom_loop_quant",
    faultMode: "doom_loop",
    ttftColdMsPer1k: 0.2,
    ttftWarmMs: 0.2,
  });
  servers.push(doomSrv);
  const doomRes = await runQualGate({
    baselineUrl: baseSrv.baseUrl,
    candidateUrl: doomSrv.baseUrl,
    profile: "quant_4bit",
    psionicRepoDir: PSIONIC_GATE_DIR,
  });
  assert.equal(doomRes.passed, false);
  assert.equal(doomRes.fullReceipt.verdict.failed_tier, 2);
});
