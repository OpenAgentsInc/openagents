import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  QClassEModuleRegistry,
  QQuarantinePromotionController,
  QSovereignDelegateCommander,
  buildSanitizedDelegateEnv,
  computeExpectedTotalCostLossUnits,
  createIdentityLoraAdapter,
  createLoopbackProviderProxy,
  evaluateTwoGateEscalation,
  forwardRank8Lora,
  harvestDecontaminatedAtifTraces,
  initRank8LoraAdapter,
  trainRank8LoraAdamW,
  verifyAndHotswapLoraAdapter,
  type AtifCandidateTrace
} from "../src/index.ts"

describe("Phase Q4 — Rank-8 LoRA, Ch 274 Quarantine, #authority Escalation & Sovereign Delegates", () => {
  it("redacts Gitleaks-class secrets and blocks Ch 247 held-out task IDs from ATIF-v1.8 training", () => {
    const heldOut = new Set(["tb2_regex_log_01", "tb2_nginx_conf_04"])
    const rawTraces: ReadonlyArray<AtifCandidateTrace> = [
      {
        schema: "ATIF-v1.8",
        taskId: "train_edit_01",
        prompt: "Use key sk-proj-1234567890abcdefghijklmnop and token ghp_1234567890abcdefghijklmnopqrstuv",
        response: "Auth Bearer oa_at_secret_session_token_999999",
        features64: Array.from({ length: 64 }, (_, i) => (i % 4 === 1 ? 1.0 : 0.0)),
        baseLogits: [0, 0, 0, 0, 0],
        targetClass: 1
      },
      {
        schema: "ATIF-v1.8",
        taskId: "tb2_regex_log_01",
        prompt: "Held-out eval prompt",
        response: "Must never enter LoRA training",
        features64: Array.from({ length: 64 }, () => 0),
        baseLogits: [0, 0, 0, 0, 0],
        targetClass: 2
      }
    ]

    const harvested = harvestDecontaminatedAtifTraces(rawTraces, heldOut)
    expect(harvested.admitted).toHaveLength(1)
    expect(harvested.blockedHeldOutTaskIds).toEqual(["tb2_regex_log_01"])
    expect(harvested.totalSecretsRedacted).toBeGreaterThanOrEqual(3)
    expect(harvested.admitted[0]?.prompt).not.toContain("sk-proj-")
    expect(harvested.admitted[0]?.prompt).not.toContain("ghp_")
    expect(harvested.admitted[0]?.response).not.toContain("oa_at_")
  })

  it("trains H2_ROUTING_ONLY rank-8 LoRA to 100% held-out accuracy and enforces Ch 274 4-Gate Quarantine", () => {
    const baseSha = "a".repeat(64)
    const coreSha = "b".repeat(64)

    // Identity & step-0 B=0 adapter reproduce base logits bit-for-bit
    const idAd = createIdentityLoraAdapter(baseSha, coreSha)
    const initAd = initRank8LoraAdapter({ seed: 42, rank: 8, baseModelSha256: baseSha, coreModuleSha256: coreSha })
    const sampleFeat = Array.from({ length: 64 }, (_, i) => (i % 4 === 0 ? 1.0 : 0.1))
    const baseLogits = [0.5, -0.2, 0.1, 0.0, -0.4]

    expect(Array.from(forwardRank8Lora(idAd, sampleFeat, baseLogits).logits)).toEqual(baseLogits)
    expect(Array.from(forwardRank8Lora(initAd, sampleFeat, baseLogits).logits)).toEqual(baseLogits)

    // Build 32 train + 48 held-out routing traces across 4 Class-E modules
    const makeRow = (id: string, cls: number): AtifCandidateTrace => ({
      schema: "ATIF-v1.8",
      taskId: id,
      prompt: "route",
      response: "ok",
      features64: Array.from({ length: 64 }, (_, d) => (d % 4 === cls - 1 ? 1.0 : 0.02)),
      baseLogits: [0.1, 0.0, 0.0, 0.0, 0.0],
      targetClass: cls
    })

    const trainSet = Array.from({ length: 32 }, (_, i) => makeRow(`tr_${i}`, (i % 4) + 1))
    const heldOutSet = Array.from({ length: 48 }, (_, i) => makeRow(`ho_${i}`, (i % 4) + 1))

    let baseCorrect = 0
    for (const row of heldOutSet) {
      if (forwardRank8Lora(initAd, row.features64, row.baseLogits).bestClass === row.targetClass) {
        baseCorrect += 1
      }
    }
    expect(baseCorrect).toBe(0)

    const trained = trainRank8LoraAdamW(initAd, trainSet, { steps: 90, lr: 0.08 })
    expect(trained.finalLoss).toBeLessThan(trained.initialLoss)

    let candCorrect = 0
    for (const row of heldOutSet) {
      if (forwardRank8Lora(trained.adapter, row.features64, row.baseLogits).bestClass === row.targetClass) {
        candCorrect += 1
      }
    }
    expect(candCorrect).toBe(48)

    expect(verifyAndHotswapLoraAdapter(trained.adapter, baseSha, coreSha).ok).toBe(true)
    expect(verifyAndHotswapLoraAdapter(trained.adapter, "c".repeat(64), coreSha).status).toBe(
      "adapter_base_mismatch"
    )

    // Ch 274 4-Gate Quarantine + atomic rollback
    const qCtrl = new QQuarantinePromotionController("sha_champion_v1")
    expect(qCtrl.stageCandidate(trained.adapter.adapterSha256, "win_01")).toBe("promoted")
    expect(
      qCtrl.tryPromote({
        basePassBps: 2290,
        candPassBps: 10000,
        noise2SigmaBps: 500,
        retainedDropBps: 0,
        baseLogLossMilli: 1609,
        candLogLossMilli: 45,
        baseConfErrBps: 200,
        candConfErrBps: 0,
        exactReplayOk: true,
        typedRefusalOk: true,
        candLatencyUs: 120,
        maxLatencyUs: 5000,
        candMemMb: 2450,
        maxMemMb: 16000
      })
    ).toBe("promoted")
    expect(qCtrl.getState().canonicalSha).toBe(trained.adapter.adapterSha256)
    expect(qCtrl.getState().generation).toBe(2)

    expect(qCtrl.atomicRollback("sha_champion_v1", "win_bad")).toBe("promoted")
    expect(qCtrl.getState().canonicalSha).toBe("sha_champion_v1")
    expect(qCtrl.stageCandidate("sha_retry", "win_bad")).toBe("window_excluded")
  })

  it("enforces LoopbackProviderProxy zero-secret env, Two-Gate escalation, and worktree diff verification", async () => {
    expect(
      evaluateTwoGateEscalation({
        delegateConnected: true,
        explicitUserTag: false,
        initialTokens: 12_000,
        consecutiveThinkCaps: 1,
        madeEdit: false,
        unchangedFailCycles: 2,
        taintState: "clean"
      })
    ).toBe("stay_local")

    expect(
      evaluateTwoGateEscalation({
        delegateConnected: true,
        explicitUserTag: false,
        initialTokens: 12_000,
        consecutiveThinkCaps: 2,
        madeEdit: false,
        unchangedFailCycles: 0,
        taintState: "tainted"
      })
    ).toBe("ask_taint")

    expect(
      computeExpectedTotalCostLossUnits({
        computeCents: 0,
        lambdaTimeBps: 50,
        tAgentSec: 20,
        passBps: 8000,
        fallbackCents: 100
      })
    ).toBe(201_000)

    // Mock upstream provider checking real secret never leaves parent process
    let sawRealUpstreamSecret = false
    const upstream = http.createServer((req, res) => {
      if (req.headers["authorization"] === "Bearer sk-real-top-secret-parent-only-999") {
        sawRealUpstreamSecret = true
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    const upAddr = upstream.address() as AddressInfo

    const proxy = await createLoopbackProviderProxy({
      upstreamUrl: `http://127.0.0.1:${upAddr.port}`,
      resolveRealBearerSecret: () => "sk-real-top-secret-parent-only-999"
    })

    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q4-cmd-"))
    try {
      fs.writeFileSync(path.join(tmpRepo, "value.js"), "module.exports = 1;\n", "utf8")
      execFileSync("git", ["init", "-q"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.email", "q4@openagents.com"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.name", "Q4"], { cwd: tmpRepo })
      execFileSync("git", ["add", "."], { cwd: tmpRepo })
      execFileSync("git", ["commit", "-qm", "init"], { cwd: tmpRepo })

      const childEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: proxy.proxyBaseUrl,
        ephemeralToken: "oa_lbp_demo123",
        delegate: "antigravity",
        baseEnv: {
          PATH: process.env["PATH"] ?? "",
          OPENAI_API_KEY: "sk-must-be-stripped",
          ANTHROPIC_API_KEY: "sk-ant-must-be-stripped"
        }
      })
      expect(childEnv["SSH_CONNECTION"]).toBe("1")
      expect(childEnv["OPENAI_API_KEY"]).toBeUndefined()
      expect(childEnv["ANTHROPIC_API_KEY"]).toBeUndefined()
      expect(childEnv["AGY_AUTH_TOKEN"]).toBe("oa_lbp_demo123")

      const commander = new QSovereignDelegateCommander({
        proxy,
        classEExecutor: new QClassEModuleRegistry()
      })

      // 1. Tainted session without explicit user approval is refused immediately
      const taintBlocked = await commander.dispatchInIsolatedWorktree({
        delegate: "claude",
        prompt: "Fix value.js",
        repoRootCwd: tmpRepo,
        taintState: "tainted",
        executeInWorktree: async () => ({ summary: "should not run" })
      })
      expect(taintBlocked.admitted).toBe(false)
      expect(taintBlocked.reason).toContain("tainted_session")

      // 2. Clean session runs in isolated worktree via ephemeral token, verifies locally + Class-E diff-verify
      let capturedToken = ""
      const admitted = await commander.dispatchInIsolatedWorktree({
        delegate: "antigravity",
        prompt: "Update value.js to export 42",
        repoRootCwd: tmpRepo,
        taintState: "clean",
        verifyCommand: ["node", ["-e", "if (require('./value.js') !== 42) process.exit(1)"]],
        executeInWorktree: async ({ worktreeDir, sanitizedEnv }) => {
          capturedToken = sanitizedEnv["OA_LOOPBACK_BEARER_TOKEN"] ?? ""
          const pingRes = await fetch(`${sanitizedEnv["OA_LOOPBACK_PROXY_URL"]}/v1/models`, {
            headers: { authorization: `Bearer ${capturedToken}` }
          })
          expect(pingRes.status).toBe(200)
          fs.writeFileSync(path.join(worktreeDir, "value.js"), "module.exports = 42;\n", "utf8")
          return { summary: "Updated value.js to 42", costUsd: 0.02 }
        }
      })

      expect(admitted.admitted).toBe(true)
      expect(sawRealUpstreamSecret).toBe(true)
      expect(admitted.classEDiffReceipt).toHaveLength(64)
      expect(admitted.localVerifyExitCode).toBe(0)

      // Token is revoked immediately after worktree run finishes!
      const revokedRes = await fetch(`${proxy.proxyBaseUrl}/v1/models`, {
        headers: { authorization: `Bearer ${capturedToken}` }
      })
      expect(revokedRes.status).toBe(401)
    } finally {
      await proxy.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })
})
