// Firm reason: 6 (Approved packages/agent Vitest suite — verifies Ch 247 split firewall, GPU parsing, reward/CTRF parsing, container launcher reuse, 51-way LPT parallel batch scheduler, live Wald SPRT, and GCP fleet planner).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  BUILTIN_TBENCH_AUTOCOMPLETE_TASKS,
  parseTBenchSlashCommand
} from "@openagentsinc/shared/composer-tbench.ts"
import {
  LiveTBenchSprtController,
  buildExperimentLedgerV2Entry,
  buildParallelExecutionPlan,
  classifyTBenchTaskSplit,
  computeTaskClusterBootstrapCI,
  computeUnbiasedPassAtK,
  isSealedTBenchSplit,
  loadTBenchSplitsManifest,
  loadTBenchTaskFromDirectory,
  parseCtrfCriteria,
  parseTBenchRewardOutput,
  pickStickyInferenceReplica,
  resolveSeparateVerifierArtifactCopySpec,
  resolveSplitTaskSlugs,
  summarizeTBenchBatchRecords,
  type TBenchInferenceReplicaSpec,
  type TBenchTrialExecutionRecord,
  type TBenchWorkerNodeSpec
} from "../src/q/tbench/index.ts"
import {
  wrapContainerShellInvocation,
  type SessionContainerBinding
} from "../src/sandbox/containerToolRouter.ts"
import {
  buildGcloudProvisionCommands,
  buildGcloudTeardownCommands,
  buildGcpTBenchFleetPlan,
  exportRunnerFleetManifest
} from "../../../scripts/gcp-tbench-fleet/fleet.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..")
const SPLITS_PATH = path.join(REPO_ROOT, "evals", "terminal-bench", "splits", "tb41-splits.json")

describe("Terminal-Bench Ch 247 firewall, runtime hardening, 51-way batch runner & GCP fleet", () => {
  it("keeps BUILTIN_TBENCH_AUTOCOMPLETE_TASKS 100% free of sealed Ch 247 blind/vault holdouts", () => {
    const manifest = loadTBenchSplitsManifest({ splitsFilePath: SPLITS_PATH })
    expect(manifest).not.toBeNull()
    const sealed = new Set([
      ...manifest!.splits.tb41_confirm,
      ...manifest!.splits.tb41_vault,
      ...manifest!.splits.tb2_vault10_holdout
    ])

    for (const item of BUILTIN_TBENCH_AUTOCOMPLETE_TASKS) {
      expect(sealed.has(item.slug)).toBe(false)
      if (item.suite === "tb4") {
        expect(manifest!.splits.tb41_dev).toContain(item.slug)
      }
      if (item.suite === "tb2") {
        expect(manifest!.splits.tb2_anchor12_dev).toContain(item.slug)
      }
    }

    const parsedOverride = parseTBenchSlashCommand("/tbench cad-model --allow-sealed-holdout")
    expect(parsedOverride?.allowSealedHoldout).toBe(true)
    expect(parseTBenchSlashCommand("/tbench payments-pipeline-fix")?.allowSealedHoldout).toBe(false)
  })

  it("parses [environment] gpus, gpu_types, and Ch 247 split classification from task.toml", () => {
    const manifest = loadTBenchSplitsManifest({ splitsFilePath: SPLITS_PATH })
    expect(classifyTBenchTaskSplit("cad-model", "tb4", manifest)).toBe("tb41_confirm")
    expect(isSealedTBenchSplit("tb41_confirm")).toBe(true)
    expect(isSealedTBenchSplit("tb41_vault")).toBe(true)
    expect(isSealedTBenchSplit("tb2_vault10_holdout")).toBe(true)
    expect(isSealedTBenchSplit("tb41_dev")).toBe(false)

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tb-gpu-parse-"))
    const taskDir = path.join(tmpRoot, "math-eval-grader")
    fs.mkdirSync(path.join(taskDir, "environment"), { recursive: true })
    fs.mkdirSync(path.join(taskDir, "tests"), { recursive: true })
    fs.writeFileSync(
      path.join(taskDir, "task.toml"),
      [
        '[task]',
        'name = "terminal-bench/math-eval-grader"',
        '[environment]',
        'cpus = 16',
        'memory_mb = 24576',
        'gpus = 1',
        'gpu_types = ["H100", "L4"]',
        '[verifier]',
        'timeout_sec = 900'
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(taskDir, "instruction.md"), "Solve GPU grading task.\n", "utf8")
    fs.writeFileSync(path.join(taskDir, "tests", "test.sh"), "#!/bin/bash\necho 1 > /logs/verifier/reward.txt\n", "utf8")
    try {
      const loaded = loadTBenchTaskFromDirectory(taskDir, "tb4", "TB 4.1")
      expect(loaded).not.toBeNull()
      expect(loaded?.cpus).toBe(16)
      expect(loaded?.memoryMb).toBe(24576)
      expect(loaded?.gpus).toBe(1)
      expect(loaded?.gpuTypes).toEqual(["H100", "L4"])
      expect(loaded?.verifierTimeoutSec).toBe(900)
      expect(loaded?.ch247Split).toBe("tb41_dev")
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("parses verifier reward & CTRF safely and never passes timed-out runs", () => {
    expect(parseTBenchRewardOutput("1\n", 0, false)).toBe(1)
    expect(parseTBenchRewardOutput('{"reward": 0.75}', 0, false)).toBe(0.75)
    expect(parseTBenchRewardOutput("", 0, false)).toBe(1)
    expect(parseTBenchRewardOutput("", 0, true)).toBe(0)
    expect(parseTBenchRewardOutput("invalid", 1, false)).toBe(0)

    const ctrf = parseCtrfCriteria(
      JSON.stringify({
        results: {
          tests: [
            { name: "test_a", status: "passed" },
            { name: "test_b", status: "failed", message: "mismatch" }
          ]
        }
      })
    )
    expect(ctrf.passed).toBe(1)
    expect(ctrf.total).toBe(2)
    expect(ctrf.criteria[1]?.message).toBe("mismatch")
  })

  it("reuses deterministic container shell launcher scripts instead of leaking files per tool call", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tb-launcher-"))
    const launcherDir = path.join(tmpRoot, "bin")
    const mirrorDir = path.join(tmpRoot, "workspace")
    fs.mkdirSync(mirrorDir, { recursive: true })
    const binding: SessionContainerBinding = {
      containerName: "oa-tb-test-ctr",
      dockerBin: "/usr/bin/docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: mirrorDir,
      launcherDir
    }
    try {
      const inv1 = { command: "ls", cwd: mirrorDir, shell: "/bin/sh", env: {} }
      const inv2 = { command: "pwd", cwd: mirrorDir, shell: "/bin/sh", env: {} }
      wrapContainerShellInvocation(inv1, binding)
      wrapContainerShellInvocation(inv2, binding)
      expect(inv1.shell).toBe(inv2.shell)
      expect(fs.readdirSync(launcherDir)).toHaveLength(1)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("bin-packs all 51 TB 4.1 tasks with LPT, routes GPU tasks strictly to GPU workers, and preserves sticky Snapshot-B affinity", () => {
    const manifest = loadTBenchSplitsManifest({ splitsFilePath: SPLITS_PATH })!
    const { slugs } = resolveSplitTaskSlugs(manifest, "tb41_all")
    expect(slugs).toHaveLength(51)

    const tasks = slugs.map((slug) => ({
      slug,
      suite: "tb4" as const,
      category: manifest.tasks[slug]!.category,
      cpus: manifest.tasks[slug]!.cpus,
      gpus: manifest.tasks[slug]!.gpus
    }))
    const workers: ReadonlyArray<TBenchWorkerNodeSpec> = [
      { id: "cpu-1", host: "10.0.0.1", transport: "ssh", vcpus: 60, memoryGb: 120, gpus: 0 },
      { id: "cpu-2", host: "10.0.0.2", transport: "ssh", vcpus: 60, memoryGb: 120, gpus: 0 },
      { id: "cpu-3", host: "10.0.0.3", transport: "ssh", vcpus: 60, memoryGb: 120, gpus: 0 },
      { id: "cpu-4", host: "10.0.0.4", transport: "ssh", vcpus: 60, memoryGb: 120, gpus: 0 },
      { id: "gpu-1", host: "10.0.0.5", transport: "ssh", vcpus: 24, memoryGb: 96, gpus: 2 }
    ]
    const replicas: ReadonlyArray<TBenchInferenceReplicaSpec> = [
      { id: "v6e-1", baseUrl: "http://10.128.0.80:8093", maxConcurrentSlots: 32 },
      { id: "v6e-2", baseUrl: "http://10.128.0.81:8093", maxConcurrentSlots: 32 }
    ]

    const plan = buildParallelExecutionPlan({
      tasks,
      workers,
      inferenceReplicas: replicas,
      mode: "eval",
      kTrials: 1
    })

    expect(plan.assignments).toHaveLength(51)
    expect(plan.unroutableGpuTasks).toEqual([])
    const gpuAssignments = plan.assignments.filter((a) => a.gpus > 0)
    expect(gpuAssignments.map((a) => a.taskSlug).sort()).toEqual([
      "jax-speedrun-gpu",
      "math-eval-grader"
    ])
    expect(gpuAssignments.every((a) => a.workerId === "gpu-1")).toBe(true)

    for (const wl of plan.workerLoadSummary) {
      expect(wl.assignedVcpus).toBeLessThanOrEqual(wl.capacityVcpus)
      expect(wl.assignedGpus).toBeLessThanOrEqual(wl.capacityGpus)
    }

    // Sticky routing must map the same trialId deterministically to the same replica every time
    const r1 = pickStickyInferenceReplica("payments-pipeline-fix__r1", replicas)
    const r2 = pickStickyInferenceReplica("payments-pipeline-fix__r1", replicas)
    expect(r1.id).toBe(r2.id)
  })

  it("drives live Wald SPRT early futility bailout and enforces Ch 247 blind summary redaction", () => {
    const sprt = new LiveTBenchSprtController({ maxTasks: 8 })
    expect(
      sprt.recordPairedOutcome({ taskSlug: "t1", championPassed: true, candidatePassed: false })
        ?.decision
    ).toBe("continue")
    expect(
      sprt.recordPairedOutcome({ taskSlug: "t2", championPassed: true, candidatePassed: false })
        ?.decision
    ).toBe("continue")
    expect(
      sprt.recordPairedOutcome({ taskSlug: "t3", championPassed: true, candidatePassed: false })
        ?.decision
    ).toBe("stop_futility")
    expect(sprt.shouldAbortEarly()).toBe(true)

    expect(computeUnbiasedPassAtK(3, 1, 3)).toBe(1)
    expect(computeUnbiasedPassAtK(3, 1, 1)).toBeCloseTo(1 / 3, 6)
    const ci = computeTaskClusterBootstrapCI([0, 1, 1, 0, 1], { resamples: 1000, seed: 7 })
    expect(ci.mean).toBeCloseTo(0.6, 5)
    expect(ci.ci95Low).toBeLessThanOrEqual(ci.mean)
    expect(ci.ci95High).toBeGreaterThanOrEqual(ci.mean)

    const records: ReadonlyArray<TBenchTrialExecutionRecord> = [
      {
        trialId: "cad-model__r1__champion",
        taskSlug: "cad-model",
        category: "Hardware",
        replicate: 1,
        arm: "champion",
        status: "failed",
        reward: 0,
        passed: false,
        turns: 12,
        promptTokens: 50_000,
        decodeTokens: 4_000,
        tAgentSec: 120,
        tSetupSec: 1.5,
        verifierDurationSec: 10,
        costUsd: 0,
        snapshotBInvalidations: 0,
        workerId: "cpu-1",
        inferenceReplicaId: "v6e-1"
      },
      {
        trialId: "cad-model__r1__candidate",
        taskSlug: "cad-model",
        category: "Hardware",
        replicate: 1,
        arm: "candidate",
        status: "passed",
        reward: 1,
        passed: true,
        turns: 8,
        promptTokens: 40_000,
        decodeTokens: 3_000,
        tAgentSec: 80,
        tSetupSec: 1.4,
        verifierDurationSec: 10,
        costUsd: 0,
        snapshotBInvalidations: 0,
        workerId: "cpu-1",
        inferenceReplicaId: "v6e-1"
      }
    ]
    const blindSummary = summarizeTBenchBatchRecords({
      expId: "exp-test-blind",
      mode: "paired-abba",
      split: "tb41_confirm",
      blindMode: true,
      kTrials: 1,
      totalTasksPlanned: 1,
      records
    })
    expect(blindSummary.perTaskResults).toEqual([])
    expect(blindSummary.passAt1).toBe(1)
    expect(blindSummary.basePassAt1).toBe(0)
    expect(blindSummary.discordantRescues).toBe(1)
    expect(blindSummary.discordantRegressions).toBe(0)

    const ledgerRow = buildExperimentLedgerV2Entry({
      summary: blindSummary,
      agentId: "judge-test",
      hardwareTier: "gcp-tier-a",
      championCommit: "abc1234",
      candidateCommit: "def5678",
      tbGitCommit: "4070d6cef56a7d20cb5dc98d5e10ada88a6b9440",
      failureClassTargeted: "F8_THINKING_TIMEOUT_BURN",
      targetLayer: "L1",
      hypothesis: "Test receipt generation",
      changedSurface: "packages/agent",
      holdoutVerdict: "promoted",
      committedOrRolledBack: "committed"
    })
    expect(ledgerRow["schema"]).toBe("openagents.agent-q.experiment-ledger.v2")
    expect(ledgerRow["passAt1"]).toBe(1)
  })

  it("plans all 3 GCP fleet tiers on openagentsgemini with hypervisor DELETE safety rails", () => {
    for (const tier of ["tier-a", "tier-b", "tier-c"] as const) {
      const plan = buildGcpTBenchFleetPlan({
        tier,
        split: "tb41_all",
        kTrials: 1,
        runTag: "testrun",
        splitsFilePath: SPLITS_PATH
      })
      expect(plan.project).toBe("openagentsgemini")
      expect(plan.unroutableGpuTasks).toEqual([])
      expect(plan.totalCapacityVcpus).toBeGreaterThanOrEqual(plan.requiredVcpus)
      expect(plan.totalCapacityGpus).toBeGreaterThanOrEqual(tier === "tier-b" ? 1 : plan.requiredGpus)
      expect(plan.estSweepMinutesLow).toBeGreaterThan(0)
      expect(plan.estSweepCostUsd).toBeGreaterThan(0)

      const upCmds = buildGcloudProvisionCommands(plan, { dockerSnapshotExists: true })
      expect(upCmds).toHaveLength(plan.workers.length)
      for (const cmd of upCmds) {
        expect(cmd).toContain("--instance-termination-action=DELETE")
        expect(cmd.some((a) => a.startsWith("--max-run-duration="))).toBe(true)
        expect(cmd.some((a) => a.includes("source-snapshot=oa-tbench-v410-docker-snap"))).toBe(true)
      }

      const downCmds = buildGcloudTeardownCommands(plan)
      expect(downCmds.length).toBeGreaterThanOrEqual(1)
      expect(downCmds[0]).toContain("delete")

      const runnerManifest = exportRunnerFleetManifest(plan)
      expect(runnerManifest.workers).toHaveLength(plan.workers.length)
    }
  })

  it("stages separate-verifier artifacts without double-nesting trailing-slash directories", () => {
    expect(resolveSeparateVerifierArtifactCopySpec("/app/")).toEqual({
      isDirectoryContents: true,
      sourceContainerPath: "/app/.",
      targetContainerDir: "/app"
    })
    expect(resolveSeparateVerifierArtifactCopySpec("/app/.")).toEqual({
      isDirectoryContents: true,
      sourceContainerPath: "/app/.",
      targetContainerDir: "/app"
    })
    expect(resolveSeparateVerifierArtifactCopySpec("/app/src/")).toEqual({
      isDirectoryContents: true,
      sourceContainerPath: "/app/src/.",
      targetContainerDir: "/app/src"
    })
    expect(resolveSeparateVerifierArtifactCopySpec("/app/filter.py")).toEqual({
      isDirectoryContents: false,
      sourceContainerPath: "/app/filter.py",
      targetContainerDir: "/app"
    })
    expect(resolveSeparateVerifierArtifactCopySpec("/app/fast_networkx")).toEqual({
      isDirectoryContents: false,
      sourceContainerPath: "/app/fast_networkx",
      targetContainerDir: "/app"
    })
  })

  it("loads Ch 247 splits manifest from external working directories via module-relative fallback", () => {
    const prevCwd = process.cwd()
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-splits-outside-"))
    try {
      process.chdir(outsideDir)
      const manifest = loadTBenchSplitsManifest({ env: {} })
      expect(manifest).not.toBeNull()
      expect(manifest!.splits.tb2_anchor12_dev.length).toBe(12)
      expect(manifest!.splits.tb2_vault10_holdout.length).toBe(10)
    } finally {
      process.chdir(prevCwd)
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })
})
