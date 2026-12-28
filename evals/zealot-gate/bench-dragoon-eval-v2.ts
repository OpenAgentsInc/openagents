#!/usr/bin/env bun
/**
 * Live Held-Out ATIF-v2.0 Benchmark for Dragoon-Eval v2-2048ctx (`openagents#15072` Box 4).
 *
 * Evaluates `oa.dragoon.eval-300m.v2-2048ctx.q8.dq8` via `createDragoonEvalBackgroundWorker`
 * strictly on the held-out validation split (`indices 57..70`, 14 unseen bug-fix trajectories)
 * of `dragoon-eval-bugfix-v1.atif.jsonl`:
 *   1. Reconstructs the pre-regression-test target file (`git show <commit>^:<targetTestFile>`,
 *      or absent when `<targetTestFile>` was newly created in `<commit>`) inside an isolated
 *      symlink-spine overlay so ground-truth post-commit tests are never leaked into patching.
 *   2. Enqueues all 14 held-out trajectories synchronously to measure active-turn blocking
 *      overhead (`p50`, `p99`, `max` in milliseconds — must be `~0 ms` non-blocking).
 *   3. Drains background synthesis against live `POST /v1/dragoon/eval` and executes synthesized
 *      tests via real `vitest run --maxWorkers=2` inside `verifySynthesizedTestInSandbox`.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import {
  createDragoonEvalBackgroundWorker,
  extractBugFixCandidatesFromAtifJsonl,
  type DragoonEvalSynthesisReceipt
} from "../../packages/agent/src/psionic-engine/zeratul/dragoonEvalWorker.ts"

const DRAGOON_URL = process.env.DRAGOON_URL ?? "http://127.0.0.1:18095"
const REPO_ROOT = process.cwd()

const args = process.argv.slice(2)
const outFlag = args.find((a) => a.startsWith("--out="))?.slice("--out=".length)
const atifFlag = args.find((a) => a.startsWith("--atif="))?.slice("--atif=".length)
const widthFlag = args.find((a) => a.startsWith("--ffn-width="))?.slice("--ffn-width=".length)
const maxTokensFlag = args.find((a) => a.startsWith("--max-tokens="))?.slice("--max-tokens=".length)

const OUT_PATH =
  outFlag ??
  path.resolve(REPO_ROOT, "evals/zealot-gate/receipts/lane2-dragoon-eval-v2-bench.json")
const ATIF_PATH =
  atifFlag ??
  process.env.DRAGOON_EVAL_ATIF_PATH ??
  path.resolve(REPO_ROOT, "evals/zealot-gate/corpus/dragoon-eval-bugfix-v1.atif.jsonl")
const FFN_WIDTH: 1408 | 2816 = widthFlag === "2816" ? 2816 : 1408
const MAX_TOKENS = maxTokensFlag ? Number.parseInt(maxTokensFlag, 10) : 640

function pct(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]!
}

function createPreCommitOverlay(
  repoRoot: string,
  relFile: string,
  preCommitContent: string | null
): string {
  const overlayRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dgeval-pre-"))
  const parts = relFile.replace(/\\/g, "/").split("/").filter(Boolean)
  let curSrc = repoRoot
  let curDst = overlayRoot

  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!
    if (fs.existsSync(curSrc) && fs.statSync(curSrc).isDirectory()) {
      for (const entry of fs.readdirSync(curSrc)) {
        if (entry === seg || entry === ".git") continue
        try {
          fs.symlinkSync(path.join(curSrc, entry), path.join(curDst, entry))
        } catch {
          // ignore duplicate symlink
        }
      }
    }
    curSrc = path.join(curSrc, seg)
    curDst = path.join(curDst, seg)
    fs.mkdirSync(curDst, { recursive: true })
  }

  const leaf = parts[parts.length - 1]!
  if (fs.existsSync(curSrc) && fs.statSync(curSrc).isDirectory()) {
    for (const entry of fs.readdirSync(curSrc)) {
      if (entry === leaf || entry === ".git") continue
      try {
        fs.symlinkSync(path.join(curSrc, entry), path.join(curDst, entry))
      } catch {
        // ignore
      }
    }
  }

  if (preCommitContent !== null) {
    fs.writeFileSync(path.join(curDst, leaf), preCommitContent, "utf8")
  }
  return overlayRoot
}

function readGitFileAtParentCommit(repoRoot: string, commitSha: string, relFile: string): string | null {
  try {
    return execFileSync("git", ["show", `${commitSha}^:${relFile}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000
    })
  } catch {
    return null
  }
}

function extractCommitMapFromAtif(jsonlContent: string): Map<number, string> {
  const map = new Map<number, string>()
  for (const raw of jsonlContent.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>
      if (parsed["record"] !== "step") continue
      const step = parsed["step"] as Record<string, unknown> | undefined
      if (!step || step["source"] !== "user" || typeof step["step_id"] !== "number") continue
      const msg = typeof step["message"] === "string" ? step["message"] : ""
      const m = /Commit:\s*([0-9a-f]{7,40})/i.exec(msg)
      if (m?.[1]) {
        map.set(step["step_id"], m[1])
      }
    } catch {
      // skip malformed line
    }
  }
  return map
}

async function main(): Promise<void> {
  if (!fs.existsSync(ATIF_PATH)) {
    throw new Error(`ATIF-v2.0 corpus not found at ${ATIF_PATH}`)
  }

  const healthRes = await fetch(`${DRAGOON_URL}/health`, { signal: AbortSignal.timeout(5_000) })
  if (!healthRes.ok) {
    throw new Error(`Dragoon /health returned HTTP ${healthRes.status}`)
  }
  const health = (await healthRes.json()) as Record<string, unknown>

  const jsonl = fs.readFileSync(ATIF_PATH, "utf8")
  const allCandidates = extractBugFixCandidatesFromAtifJsonl(jsonl, { repoRoot: REPO_ROOT })
  const commitByStep = extractCommitMapFromAtif(jsonl)

  // Held-out validation split: indices 57..70 (trainRows = 57 -> indices 0..56)
  const heldOut = allCandidates.slice(57)
  if (heldOut.length === 0) {
    throw new Error(`Expected held-out ATIF-v2.0 rows at index >= 57, got total=${allCandidates.length}`)
  }

  const overlaysToClean: Array<string> = []
  const preparedInputs = heldOut.map((cand) => {
    const commitSha = cand.turnNumber ? commitByStep.get(cand.turnNumber) : undefined
    const targetFile = cand.targetTestFile
    if (commitSha && targetFile) {
      const preContent = readGitFileAtParentCommit(REPO_ROOT, commitSha, targetFile)
      const overlayRoot = createPreCommitOverlay(REPO_ROOT, targetFile, preContent)
      overlaysToClean.push(overlayRoot)
      return {
        ...cand,
        sessionId: "heldout-atif-v2-bench",
        repoRoot: overlayRoot
      }
    }
    return {
      ...cand,
      sessionId: "heldout-atif-v2-bench",
      repoRoot: REPO_ROOT
    }
  })

  const worker = createDragoonEvalBackgroundWorker({
    baseUrl: DRAGOON_URL,
    defaultRepoRoot: REPO_ROOT,
    ffnWidth: FFN_WIDTH,
    maxTokens: MAX_TOKENS,
    evalTimeoutMs: 45_000,
    vitestTimeoutMs: 45_000,
    maxQueueSize: 64,
    maxRetainedReceipts: 64
  })

  try {
    const enqueueLatenciesMs: Array<number> = []
    const tEnqueueWall0 = performance.now()
    for (const item of preparedInputs) {
      const enq = worker.enqueue(item)
      if (!enq.enqueued) {
        throw new Error(`Unexpected enqueue rejection: ${enq.reason}`)
      }
      enqueueLatenciesMs.push(enq.activeTurnBlockingMs)
    }
    // Also enqueue one non-ATIF schema item to prove gate skip in background
    const gateProbe = worker.enqueue({
      schemaVersion: "ATIF-v1.0",
      trajectoryId: "gate-probe-invalid-schema",
      sessionId: "heldout-atif-v2-bench",
      turnNumber: 999,
      bugSummary: "reject legacy schema",
      bugFixDiff: "--- a/packages/agent/src/x.ts\n+++ b/packages/agent/src/x.ts\n@@ -1 +1 @@\n-a\n+b\n"
    })
    const totalEnqueueWallMs = performance.now() - tEnqueueWall0
    const activeCountRightAfterEnqueue = worker.getActiveCount() + worker.getQueueDepth()

    await worker.flush()
    const receipts = worker.getReceipts()

    const heldOutReceipts = receipts.filter((r) => r.trajectoryId !== "gate-probe-invalid-schema")
    const gateReceipt = receipts.find((r) => r.trajectoryId === "gate-probe-invalid-schema")

    const sortedBlockMs = [...enqueueLatenciesMs].sort((a, b) => a - b)
    const synthLats = heldOutReceipts
      .filter((r) => r.synthesisLatencyMs > 0)
      .map((r) => r.synthesisLatencyMs)
      .sort((a, b) => a - b)
    const tokRates = heldOutReceipts
      .filter((r) => r.tokPerSec > 0)
      .map((r) => r.tokPerSec)
      .sort((a, b) => a - b)

    const passedReceipts = heldOutReceipts.filter((r) => r.status === "passed" && r.testPassed)
    const patchedOrPassed = heldOutReceipts.filter(
      (r) =>
        r.status === "passed" ||
        (r.status === "rejected_verification" && (r.verificationLatencyMs ?? 0) > 0)
    )

    const summary = {
      schemaVersion: "zealot.lane2.dragoon-eval-v2-bench.v1",
      generatedAt: new Date().toISOString(),
      dragoonHealth: health,
      corpus: {
        atifSchemaVersion: "ATIF-v2.0",
        totalCorpusTrajectories: allCandidates.length,
        trainSplitCount: 57,
        heldOutValidationCount: heldOut.length
      },
      nonBlockingActiveTurn: {
        enqueuedCount: enqueueLatenciesMs.length,
        totalSynchronousEnqueueWallMs: Number(totalEnqueueWallMs.toFixed(3)),
        p50ActiveTurnBlockingMs: Number(pct(sortedBlockMs, 0.5).toFixed(3)),
        p99ActiveTurnBlockingMs: Number(pct(sortedBlockMs, 0.99).toFixed(3)),
        maxActiveTurnBlockingMs: Number(
          (sortedBlockMs[sortedBlockMs.length - 1] ?? 0).toFixed(3)
        ),
        backgroundDeferredConfirmed: activeCountRightAfterEnqueue >= heldOut.length && totalEnqueueWallMs < 5
      },
      safetyAndSchemaGates: {
        invalidSchemaSkippedCleanly:
          gateProbe.enqueued &&
          gateReceipt?.status === "skipped_gate" &&
          gateReceipt?.skipOrErrorReason === "invalid_schema_version",
        allCh247BlindClean: receipts.every((r) => r.ch247BlindClean),
        allSecretsScrubbed: receipts.every((r) => r.secretsScrubbed)
      },
      synthesisAndVitestExecution: {
        ffnWidth: FFN_WIDTH,
        heldOutEvaluated: heldOutReceipts.length,
        synthesizedValidAstCount: patchedOrPassed.length,
        vitestPassedCount: passedReceipts.length,
        vitestPassRate: Number((passedReceipts.length / heldOutReceipts.length).toFixed(4)),
        p50SynthesisLatencyMs: Number(pct(synthLats, 0.5).toFixed(2)),
        p50TokPerSec: Number(pct(tokRates, 0.5).toFixed(1)),
        rows: heldOutReceipts.map((r: DragoonEvalSynthesisReceipt) => ({
          trajectoryId: r.trajectoryId,
          turnNumber: r.turnNumber,
          targetTestFile: r.targetTestFile,
          status: r.status,
          skipOrErrorReason: r.skipOrErrorReason ?? null,
          activeTurnBlockingMs: r.activeTurnBlockingMs,
          synthesisLatencyMs: r.synthesisLatencyMs,
          verificationLatencyMs: r.verificationLatencyMs,
          tokPerSec: r.tokPerSec,
          testPassed: r.testPassed,
          synthesizedDiffPreview: (r.synthesizedDiff ?? "").slice(0, 320),
          verificationOutputPreview: (r.verificationOutput ?? "").slice(0, 240)
        }))
      }
    }

    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true })
    fs.writeFileSync(OUT_PATH, `${JSON.stringify(summary, null, 2)}\n`, "utf8")
    console.log(
      JSON.stringify(
        {
          ...summary,
          synthesisAndVitestExecution: {
            ...summary.synthesisAndVitestExecution,
            rows: summary.synthesisAndVitestExecution.rows.map((r) => ({
              trajectoryId: r.trajectoryId,
              targetTestFile: r.targetTestFile,
              status: r.status,
              skipOrErrorReason: r.skipOrErrorReason,
              tokPerSec: r.tokPerSec,
              testPassed: r.testPassed
            }))
          }
        },
        null,
        2
      )
    )
  } finally {
    await worker.dispose()
    for (const dir of overlaysToClean) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
