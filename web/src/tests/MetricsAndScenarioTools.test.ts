import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"

interface ClientMetricsModule {
  readonly DEFAULT_CLIENT_METRIC_BUDGETS: {
    readonly maxSwitchP95Ms: number
    readonly maxDocumentDomNodes: number
    readonly maxTranscriptDomNodes: number
    readonly maxAvgFrameMs: number
    readonly maxP95FrameMs: number
    readonly maxDroppedFramePct: number
    readonly maxHeapGrowthMBPerIter: number
    readonly maxDomNodeGrowthPerIter: number
    readonly maxListenerGrowthPerIter: number
  }
  readonly DOM_CENSUS_EXPRESSION: string
  readonly FRAME_TIMING_PROBE_EXPRESSION: string
  readonly parseClientMetricsArgs: (argv: ReadonlyArray<string>) => {
    readonly help: boolean
    readonly dryRun: boolean
    readonly fixtureServer: boolean
    readonly strict: boolean
    readonly url: string
    readonly chrome: string
    readonly rounds: number
    readonly soak: number
    readonly outDir: string
    readonly jsonPath: string
    readonly markdownPath: string
    readonly compare: readonly [string, string] | null
  }
  readonly computePercentiles: (values: ReadonlyArray<number>) => {
    readonly count: number
    readonly min: number
    readonly p50: number
    readonly p95: number
    readonly max: number
    readonly mean: number
  }
  readonly computeLinearSlope: (points: ReadonlyArray<readonly [number, number]>) => number
  readonly computeSoakSlopes: (
    samples: ReadonlyArray<{
      readonly iteration: number
      readonly heapMB: number
      readonly domNodes: number
      readonly listeners: number
    }>
  ) => {
    readonly heapMBPerIter: number
    readonly domNodesPerIter: number
    readonly listenersPerIter: number
  }
  readonly detectSoakLeaks: (
    samples: ReadonlyArray<{
      readonly iteration: number
      readonly heapMB: number
      readonly domNodes: number
      readonly listeners: number
    }>,
    budgets?: Record<string, number>
  ) => {
    readonly slopes: {
      readonly heapMBPerIter: number
      readonly domNodesPerIter: number
      readonly listenersPerIter: number
    }
    readonly leaks: ReadonlyArray<{
      readonly metric: string
      readonly slope: number
      readonly ceiling: number
    }>
  }
  readonly evaluateClientMetricsReport: (
    report: Record<string, unknown>,
    budgets?: Record<string, number>
  ) => { readonly ok: boolean; readonly violations: ReadonlyArray<string> }
  readonly compareClientMetricsReports: (
    baseline: Record<string, unknown>,
    candidate: Record<string, unknown>
  ) => {
    readonly ok: boolean
    readonly deltas: Record<string, number>
    readonly regressions: ReadonlyArray<string>
  }
  readonly formatClientMetricsMarkdown: (report: Record<string, unknown>) => string
  readonly formatClientMetricsJson: (report: Record<string, unknown>) => string
  readonly runDryRunSelfTest: (opts?: Record<string, unknown>) => Record<string, any>
  readonly runClientMetrics: (opts: Record<string, unknown>) => Promise<{
    readonly report: Record<string, any>
    readonly markdown: string
    readonly json: string
  }>
}

interface ProveScenarioModule {
  readonly EXIT_PROVEN: number
  readonly EXIT_NOT_PROVEN: number
  readonly EXIT_APP_ERROR: number
  readonly EXIT_SCENARIO_ERROR: number
  readonly redactSensitiveOutput: (text: string) => string
  readonly parseProveArgs: (argv: ReadonlyArray<string>) => {
    readonly help: boolean
    readonly scenario: string
    readonly base: string
    readonly head: string
    readonly repo: string
    readonly outDir: string
    readonly runner: string
    readonly installCmd: string
    readonly noInstall: boolean
    readonly timeoutMs: number
    readonly json: boolean
  }
  readonly classifyScenarioRun: (raw: Record<string, unknown>) => {
    readonly sha: string
    readonly status: "passed" | "failed" | "error"
    readonly stopped?: "app" | "scenario" | undefined
    readonly title: string
    readonly message?: string | undefined
    readonly captures: ReadonlyArray<string>
  }
  readonly buildScenarioProof: (
    base: Record<string, unknown>,
    head: Record<string, unknown>,
    linkCapture?: (path: string) => string
  ) => {
    readonly proven: boolean
    readonly exitCode: number
    readonly failsOnBase: boolean
    readonly passesOnHead: boolean
    readonly couldNotRun: "app" | "scenario" | null
    readonly verdict: string
    readonly markdown: string
    readonly captures: ReadonlyArray<string>
  }
  readonly proveScenario: (opts: Record<string, unknown>) => Promise<{
    readonly proof: {
      readonly proven: boolean
      readonly exitCode: number
      readonly failsOnBase: boolean
      readonly passesOnHead: boolean
      readonly couldNotRun: "app" | "scenario" | null
      readonly verdict: string
      readonly markdown: string
    }
    readonly exitCode: number
    readonly outDir: string
  }>
}

const loadClientMetrics = async (): Promise<ClientMetricsModule> =>
  (await import(
    pathToFileURL(path.resolve(process.cwd(), "scripts/metrics/client-metrics.mjs")).href
  )) as ClientMetricsModule

const loadProveScenario = async (): Promise<ProveScenarioModule> =>
  (await import(
    pathToFileURL(path.resolve(process.cwd(), "scripts/prove-scenario.mjs")).href
  )) as ProveScenarioModule

const gitSync = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "OpenAgents Test",
      GIT_AUTHOR_EMAIL: "test@openagents.com",
      GIT_COMMITTER_NAME: "OpenAgents Test",
      GIT_COMMITTER_EMAIL: "test@openagents.com",
      GIT_TERMINAL_PROMPT: "0"
    }
  }).trim()

describe("Client Render/Memory Soak Profiler & Scenario Proof Runner (#39)", () => {
  it("parses CLI flags, computes percentiles & settled soak slopes, catches leaks/regressions, and emits JSON + Markdown reports in client-metrics.mjs", async () => {
    const mod = await loadClientMetrics()

    // 1. Node syntax check on both scripts
    execFileSync(process.execPath, [
      "--check",
      path.resolve(process.cwd(), "scripts/metrics/client-metrics.mjs")
    ])
    execFileSync(process.execPath, [
      "--check",
      path.resolve(process.cwd(), "scripts/prove-scenario.mjs")
    ])

    // 2. CLI argument parsing
    const parsed = mod.parseClientMetricsArgs([
      "--url",
      "http://127.0.0.1:5173",
      "--rounds",
      "5",
      "--soak",
      "10",
      "--strict",
      "--out-dir",
      "/tmp/metrics"
    ])
    expect(parsed.url).toBe("http://127.0.0.1:5173")
    expect(parsed.rounds).toBe(5)
    expect(parsed.soak).toBe(10)
    expect(parsed.strict).toBe(true)
    expect(parsed.outDir).toBe("/tmp/metrics")
    expect(mod.DOM_CENSUS_EXPRESSION).toContain("transcript-viewport")
    expect(mod.FRAME_TIMING_PROBE_EXPRESSION).toContain("requestAnimationFrame")

    // 3. Percentiles & OLS slope ignore first-half warm-up but catch second-half memory/DOM leaks
    const stats = mod.computePercentiles([10, 20, 30, 40, 100])
    expect(stats).toEqual({ count: 5, min: 10, p50: 30, p95: 100, max: 100, mean: 40 })

    const warmupOnlySamples = [
      { iteration: 1, heapMB: 10, domNodes: 300, listeners: 40 },
      { iteration: 2, heapMB: 14, domNodes: 320, listeners: 45 },
      { iteration: 3, heapMB: 18, domNodes: 330, listeners: 48 },
      { iteration: 4, heapMB: 20, domNodes: 330, listeners: 48 },
      { iteration: 5, heapMB: 20.1, domNodes: 331, listeners: 48 },
      { iteration: 6, heapMB: 20.0, domNodes: 330, listeners: 48 },
      { iteration: 7, heapMB: 20.1, domNodes: 330, listeners: 48 },
      { iteration: 8, heapMB: 20.0, domNodes: 331, listeners: 48 }
    ]
    const warmupCheck = mod.detectSoakLeaks(warmupOnlySamples)
    expect(warmupCheck.leaks).toHaveLength(0)

    const leakingSamples = [
      { iteration: 1, heapMB: 10, domNodes: 300, listeners: 40 },
      { iteration: 2, heapMB: 14, domNodes: 340, listeners: 80 },
      { iteration: 3, heapMB: 18, domNodes: 380, listeners: 120 },
      { iteration: 4, heapMB: 22, domNodes: 420, listeners: 160 },
      { iteration: 5, heapMB: 26, domNodes: 460, listeners: 200 },
      { iteration: 6, heapMB: 30, domNodes: 500, listeners: 240 }
    ]
    const leakCheck = mod.detectSoakLeaks(leakingSamples)
    expect(leakCheck.leaks.map((l) => l.metric)).toEqual([
      "heapMBPerIter",
      "domNodesPerIter",
      "listenersPerIter"
    ])
    expect(leakCheck.slopes.heapMBPerIter).toBeCloseTo(4, 2)

    // 4. Dry-run self-test passes gate and writes JSON + Markdown files
    const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "oa-client-metrics-test-"))
    try {
      const { report, markdown, json } = await mod.runClientMetrics({
        dryRun: true,
        rounds: 3,
        soak: 6,
        outDir: tmpOut
      })
      expect(report.gate.ok).toBe(true)
      expect(report.meta.mode).toBe("dry-run")
      expect(markdown).toContain("# OpenAgents Client Render & Memory Soak Report")
      expect(markdown).toContain("## 1. Thread-Switch Latency")
      expect(markdown).toContain("## 2. DOM Node Census")
      expect(markdown).toContain("## 3. VirtualList Streaming Frame Timing")
      expect(markdown).toContain("## 4. Long-Session Soak Growth")

      const writtenJson = JSON.parse(
        await fs.readFile(path.join(tmpOut, "client-metrics.json"), "utf8")
      ) as Record<string, any>
      const writtenMd = await fs.readFile(path.join(tmpOut, "client-metrics.md"), "utf8")
      expect(writtenJson.schemaVersion).toBe(1)
      expect(writtenJson.gate.ok).toBe(true)
      expect(writtenMd).toBe(markdown)
      expect(json.trim().startsWith("{")).toBe(true)

      // 5. Gate & comparison catch intentional DOM/frame/soak regressions
      const regressed = structuredClone(report)
      regressed.threadSwitch.summary.p95 = 420
      regressed.domCensus.documentNodes = 6_500
      regressed.streamingFrames.avgFrameMs = 34
      regressed.soak.samples = leakingSamples
      regressed.soak.slopes = leakCheck.slopes
      const gateResult = mod.evaluateClientMetricsReport(regressed)
      expect(gateResult.ok).toBe(false)
      expect(gateResult.violations.length).toBeGreaterThanOrEqual(4)

      const cmp = mod.compareClientMetricsReports(report, regressed)
      expect(cmp.ok).toBe(false)
      expect(cmp.regressions.length).toBeGreaterThanOrEqual(3)

      // 6. Direct CLI execution in dry-run --strict mode exits 0 cleanly
      const cliOut = execFileSync(
        process.execPath,
        [
          path.resolve(process.cwd(), "scripts/metrics/client-metrics.mjs"),
          "--dry-run",
          "--strict",
          "--rounds",
          "2",
          "--soak",
          "4"
        ],
        { encoding: "utf8" }
      )
      expect(cliOut).toContain("OpenAgents Client Render & Memory Soak Report")
      expect(cliOut).toContain("PASS")
    } finally {
      await fs.rm(tmpOut, { recursive: true, force: true })
    }
  })

  it("classifies prove-scenario outcomes across all exit codes (0/1/2/3), redacts tokens, and proves a real before/after git worktree fix", async () => {
    const mod = await loadProveScenario()

    // 1. CLI arg parsing
    const args = mod.parseProveArgs([
      "scripts/scenarios/bug.mjs",
      "--base",
      "origin/main",
      "--head",
      "HEAD",
      "--json"
    ])
    expect(args.scenario).toBe("scripts/scenarios/bug.mjs")
    expect(args.base).toBe("origin/main")
    expect(args.head).toBe("HEAD")
    expect(args.json).toBe(true)

    // 2. Secret redaction
    const redacted = mod.redactSensitiveOutput(
      "opened /pair#token=secret123?access_token=abc999 Authorization: Bearer tok_super_secret sk-ant-999999999"
    )
    expect(redacted).not.toContain("secret123")
    expect(redacted).not.toContain("abc999")
    expect(redacted).not.toContain("tok_super_secret")
    expect(redacted).not.toContain("sk-ant-999999999")

    // 3. Unit truth table for all 4 exit codes (0, 1, 2, 3)
    const sidePass = mod.classifyScenarioRun({
      sha: "bbbbbbbbbbbbbbbb",
      title: "Fix sidebar overflow",
      exitCode: 0,
      captures: ["/out/head/001-after.png"]
    })
    const sideAssertFail = mod.classifyScenarioRun({
      sha: "aaaaaaaaaaaaaaaa",
      title: "Fix sidebar overflow",
      exitCode: 1,
      stderr: "AssertionError [ERR_ASSERTION]: Expected 200 to equal 500",
      captures: ["/out/base/001-after.png"]
    })
    const sideScenarioCrash = mod.classifyScenarioRun({
      sha: "aaaaaaaaaaaaaaaa",
      title: "Fix sidebar overflow",
      exitCode: 1,
      stderr: "ReferenceError: missingHelper is not defined"
    })
    const sideAppCrash = mod.classifyScenarioRun({
      sha: "aaaaaaaaaaaaaaaa",
      title: "Fix sidebar overflow",
      exitCode: 1,
      stderr: "Error: connect ECONNREFUSED 127.0.0.1:5173"
    })
    const sideTwoTests = mod.classifyScenarioRun({
      sha: "bbbbbbbbbbbbbbbb",
      title: "Two tests",
      report: { status: "passed", executedCount: 2 }
    })

    const proven = mod.buildScenarioProof(sideAssertFail, sidePass, (p) => `https://cdn.local${p}`)
    expect(proven.exitCode).toBe(mod.EXIT_PROVEN)
    expect(proven.proven).toBe(true)
    expect(proven.failsOnBase).toBe(true)
    expect(proven.passesOnHead).toBe(true)
    expect(proven.couldNotRun).toBeNull()
    expect(proven.verdict).toMatch(/^Proven:/)
    expect(proven.markdown).toContain("|  | Base `aaaaaaaaaa` | Head `bbbbbbbbbb` |")
    expect(proven.markdown).toContain("![Base aaaaaaaaaa: after](https://cdn.local/out/base/001-after.png)")

    const bothPass = mod.buildScenarioProof(sidePass, sidePass)
    expect(bothPass.exitCode).toBe(mod.EXIT_NOT_PROVEN)
    expect(bothPass.proven).toBe(false)
    expect(bothPass.verdict).toMatch(/passes on base/)

    const bothFail = mod.buildScenarioProof(sideAssertFail, sideAssertFail)
    expect(bothFail.exitCode).toBe(mod.EXIT_NOT_PROVEN)
    expect(bothFail.verdict).toMatch(/still fails/)

    const regression = mod.buildScenarioProof(sidePass, sideAssertFail)
    expect(regression.exitCode).toBe(mod.EXIT_NOT_PROVEN)
    expect(regression.verdict).toMatch(/head breaks it/)

    const scenarioErr = mod.buildScenarioProof(sideScenarioCrash, sidePass)
    expect(scenarioErr.exitCode).toBe(mod.EXIT_SCENARIO_ERROR)
    expect(scenarioErr.couldNotRun).toBe("scenario")
    expect(scenarioErr.verdict).toMatch(/fix the scenario/)

    const appErr = mod.buildScenarioProof(sideAppCrash, sidePass)
    expect(appErr.exitCode).toBe(mod.EXIT_APP_ERROR)
    expect(appErr.couldNotRun).toBe("app")

    const multiTestErr = mod.buildScenarioProof(sideAssertFail, sideTwoTests)
    expect(multiTestErr.exitCode).toBe(mod.EXIT_APP_ERROR)
    expect(multiTestErr.verdict).toMatch(/exactly one/)

    // 4. Real end-to-end git worktree proof against a temporary git repo
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oa-prove-git-"))
    const repoDir = path.join(tmpRoot, "repo")
    const outDir = path.join(tmpRoot, "proof-out")
    await fs.mkdir(path.join(repoDir, "src"), { recursive: true })

    try {
      gitSync(repoDir, ["init", "-b", "main"])
      // Base commit contains a deliberate bug: add() subtracts instead of adding
      await fs.writeFile(
        path.join(repoDir, "src", "math.mjs"),
        "export const add = (a, b) => a - b;\n",
        "utf8"
      )
      gitSync(repoDir, ["add", "."])
      gitSync(repoDir, ["commit", "-m", "base: buggy add"])
      const baseSha = gitSync(repoDir, ["rev-parse", "HEAD"])

      // Head commit fixes the bug
      await fs.writeFile(
        path.join(repoDir, "src", "math.mjs"),
        "export const add = (a, b) => a + b;\n",
        "utf8"
      )
      gitSync(repoDir, ["add", "."])
      gitSync(repoDir, ["commit", "-m", "head: fix add"])
      const headSha = gitSync(repoDir, ["rev-parse", "HEAD"])

      // Bug-proof scenario script exercising OA_SCENARIO_APP_DIR
      const scenarioPath = path.join(tmpRoot, "prove-add.mjs")
      await fs.writeFile(
        scenarioPath,
        `import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
const modPath = path.join(process.env.OA_SCENARIO_APP_DIR, "src", "math.mjs")
const { add } = await import(pathToFileURL(modPath).href)
assert.strictEqual(add(2, 3), 5, "add(2, 3) should equal 5")
`,
        "utf8"
      )

      // 4a. Base (buggy) vs Head (fixed) => exit 0 PROVEN
      const resProven = await mod.proveScenario({
        scenario: scenarioPath,
        base: baseSha,
        head: headSha,
        repo: repoDir,
        outDir: path.join(outDir, "proven")
      })
      expect(resProven.exitCode).toBe(mod.EXIT_PROVEN)
      expect(resProven.proof.proven).toBe(true)
      expect(resProven.proof.failsOnBase).toBe(true)
      expect(resProven.proof.passesOnHead).toBe(true)
      const savedProofJson = JSON.parse(
        await fs.readFile(path.join(outDir, "proven", "proof.json"), "utf8")
      ) as { readonly proven: boolean }
      expect(savedProofJson.proven).toBe(true)

      // 4b. Head vs Head (passes on base too) => exit 1 NOT PROVEN
      const resNotProven = await mod.proveScenario({
        scenario: scenarioPath,
        base: headSha,
        head: headSha,
        repo: repoDir,
        outDir: path.join(outDir, "not-proven")
      })
      expect(resNotProven.exitCode).toBe(mod.EXIT_NOT_PROVEN)
      expect(resNotProven.proof.proven).toBe(false)

      // 4c. Broken scenario (non-assertion runtime crash) => exit 3 SCENARIO ERROR
      const brokenScenarioPath = path.join(tmpRoot, "broken-scenario.mjs")
      await fs.writeFile(
        brokenScenarioPath,
        `throw new ReferenceError("missing_control_selector");\n`,
        "utf8"
      )
      const resBroken = await mod.proveScenario({
        scenario: brokenScenarioPath,
        base: baseSha,
        head: headSha,
        repo: repoDir,
        outDir: path.join(outDir, "broken")
      })
      expect(resBroken.exitCode).toBe(mod.EXIT_SCENARIO_ERROR)
      expect(resBroken.proof.couldNotRun).toBe("scenario")

      // 4d. Invalid git revision => exit 2 APP ERROR
      const resBadRev = await mod.proveScenario({
        scenario: scenarioPath,
        base: "nonexistent-branch-xyz",
        head: headSha,
        repo: repoDir,
        outDir: path.join(outDir, "bad-rev")
      })
      expect(resBadRev.exitCode).toBe(mod.EXIT_APP_ERROR)
      expect(resBadRev.proof.couldNotRun).toBe("app")

      // 4e. Verify zero leaked detached worktrees after all runs
      const worktreeLines = gitSync(repoDir, ["worktree", "list", "--porcelain"])
        .split("\n")
        .filter((l) => l.startsWith("worktree "))
      expect(worktreeLines).toHaveLength(1)
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
