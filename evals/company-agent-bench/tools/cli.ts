import { Clock, Effect, FileSystem, Layer, Logger, ManagedRuntime, Path } from "effect"
import { fileURLToPath } from "node:url"
import { ApiHttpClientFetchLayer } from "../../../packages/shared/src/effect-http-client.ts"
import {
  NodePersistenceLayer,
  writeJsonAtomicEffect
} from "../../../packages/shared/src/node/effect-filesystem.ts"
import { evaluateSuiteBEffect } from "./blind-behavior-grader.ts"
import { mineContextBankEffect } from "./mine-context-bank.ts"
import { loadWorkspaceExportEffect, mineReplayQuestionsEffect } from "./mine-replay.ts"
import {
  isLikelyRsiProbeStdin,
  runRsiOperatorProbeEffect
} from "./rsi-operator-probe.ts"
import {
  makeOpenAgentsMemoryHarnessLayer,
  OpenAgentsMemoryHarness
} from "./openagents-memory-harness.ts"
import {
  makeSimpleSearchHarnessLayer,
  SimpleSearchHarness
} from "./simple-search-harness.ts"
import {
  CompanyBenchError,
  type CompanyBenchScorecard,
  type SuiteAGateResult,
  type SuiteAHarnessMetrics
} from "./types.ts"

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000

export const DEFAULT_PERSPECTIVE_TOLERANCE = 0.02

/**
 * Evaluates the mandatory Suite A retrieval regression gate (§9.3):
 * Pass iff:
 *   1. `openagents_memory_overall_acc >= simple_search_overall_acc`
 *   2. `perspective_collaboration_acc >= simple_search_perspective_acc - perspectiveTolerance` (default 0.02)
 *   3. `future_leakage_violations === 0` for both harnesses
 */
export const evaluateSuiteAGate = (
  simple: SuiteAHarnessMetrics,
  memory: SuiteAHarnessMetrics,
  perspectiveTolerance = DEFAULT_PERSPECTIVE_TOLERANCE
): SuiteAGateResult => {
  const failureReasons: Array<string> = []
  const overallDelta = round4(memory.overall_acc - simple.overall_acc)
  const simplePersp = simple.mentions_by_bucket_acc.perspective_collaboration
  const memoryPersp = memory.mentions_by_bucket_acc.perspective_collaboration
  const perspDelta = round4(memoryPersp - simplePersp)

  if (memory.overall_acc < simple.overall_acc) {
    failureReasons.push(
      `openagents_memory_overall_acc (${memory.overall_acc.toFixed(4)}) < simple_search_overall_acc (${simple.overall_acc.toFixed(4)})`
    )
  }
  if (memoryPersp < simplePersp - perspectiveTolerance - 1e-9) {
    failureReasons.push(
      `perspective_collaboration_acc (${memoryPersp.toFixed(4)}) < simple_search_perspective_acc - ${perspectiveTolerance} (${(simplePersp - perspectiveTolerance).toFixed(4)})`
    )
  }
  if (simple.future_leakage_violations > 0) {
    failureReasons.push(
      `simple_search reported ${simple.future_leakage_violations} future temporal cutoff violations`
    )
  }
  if (memory.future_leakage_violations > 0) {
    failureReasons.push(
      `openagents_memory reported ${memory.future_leakage_violations} future temporal cutoff violations`
    )
  }

  return {
    passed: failureReasons.length === 0,
    simple_search_overall_acc: simple.overall_acc,
    openagents_memory_overall_acc: memory.overall_acc,
    overall_delta: overallDelta,
    simple_search_perspective_acc: simplePersp,
    openagents_memory_perspective_acc: memoryPersp,
    perspective_delta: perspDelta,
    perspective_tolerance: perspectiveTolerance,
    failure_reasons: failureReasons
  }
}

export interface RunFullGateOptions {
  readonly workspaceDir: string
  readonly sourceLabel: string
  readonly perspectiveTolerance?: number | undefined
  readonly bootstrapSamples?: number | undefined
  readonly seed?: number | undefined
  readonly outScorecardPath?: string | undefined
}

/**
 * End-to-end Effect pipeline: loads workspace export via `FileSystem.FileSystem` + `Path.Path`,
 * mines sanitized Suite A + Suite B datasets, runs `SimpleSearchHarness` vs
 * `OpenAgentsMemoryHarness`, runs Suite B Elo + ablations + blind grader, and returns the
 * unified `CompanyBenchScorecard`.
 */
export const runCompanyBenchGateEffect = Effect.fn("CompanyBench.runGate")(function*(
  options: RunFullGateOptions
) {
  const nowMs = yield* Clock.currentTimeMillis
  const workspace = yield* loadWorkspaceExportEffect(options.workspaceDir)

  const minedReplay = yield* mineReplayQuestionsEffect(workspace)
  const minedContextBank = yield* mineContextBankEffect(workspace)

  const simpleLayer = makeSimpleSearchHarnessLayer(minedReplay.sanitizedWorkspace)
  const memoryLayer = makeOpenAgentsMemoryHarnessLayer(minedReplay.sanitizedWorkspace).pipe(
    Layer.provideMerge(simpleLayer)
  )

  const suiteARun = yield* Effect.gen(function*() {
    const simpleHarness = yield* SimpleSearchHarness
    const memoryHarness = yield* OpenAgentsMemoryHarness
    const simpleRes = yield* simpleHarness.evaluateSuiteA(minedReplay.questionSet.questions)
    const memoryRes = yield* memoryHarness.evaluateSuiteA(minedReplay.questionSet.questions)
    return { simple: simpleRes.metrics, memory: memoryRes.metrics }
  }).pipe(Effect.provide(memoryLayer))

  const gate = evaluateSuiteAGate(
    suiteARun.simple,
    suiteARun.memory,
    options.perspectiveTolerance ?? DEFAULT_PERSPECTIVE_TOLERANCE
  )

  const suiteB = yield* evaluateSuiteBEffect(minedContextBank.contextBankSet.snapshots, {
    candidateModels: minedReplay.sanitizedWorkspace.candidate_models,
    bootstrapSamples: options.bootstrapSamples ?? 400,
    seed: options.seed ?? 20261208
  })

  const questions = minedReplay.questionSet.questions
  const mentionQs = questions.filter((q) => q.kind === "mentions")

  const sanitizationAudit = {
    total_records_scanned:
      minedReplay.audit.total_records_scanned + minedContextBank.audit.total_records_scanned,
    redacted_count: Math.max(minedReplay.audit.redacted_count, minedContextBank.audit.redacted_count),
    leaked_secrets: minedReplay.audit.leaked_secrets + minedContextBank.audit.leaked_secrets,
    leaked_emails: minedReplay.audit.leaked_emails + minedContextBank.audit.leaked_emails,
    leaked_tokens: minedReplay.audit.leaked_tokens + minedContextBank.audit.leaked_tokens,
    passed: minedReplay.audit.passed && minedContextBank.audit.passed
  }

  const scorecard: CompanyBenchScorecard = {
    schema_version: "company-agent-bench.scorecard.v1",
    run_id: `cab_${nowMs}`,
    generated_at: new Date(nowMs).toISOString(),
    source: options.sourceLabel,
    sanitization_audit: sanitizationAudit,
    suite_a: {
      total_questions: questions.length,
      counts_by_kind: {
        authorship: questions.filter((q) => q.kind === "authorship").length,
        mentions: mentionQs.length,
        reply_matching: questions.filter((q) => q.kind === "reply_matching").length
      },
      mentions_by_bucket: {
        ownership_expertise: mentionQs.filter((q) => q.mention_bucket === "ownership_expertise")
          .length,
        current_involvement: mentionQs.filter((q) => q.mention_bucket === "current_involvement")
          .length,
        perspective_collaboration: mentionQs.filter(
          (q) => q.mention_bucket === "perspective_collaboration"
        ).length
      },
      simple_search: suiteARun.simple,
      openagents_memory: suiteARun.memory,
      gate
    },
    suite_b: suiteB,
    overall_passed: gate.passed && sanitizationAudit.passed
  }

  if (options.outScorecardPath !== undefined) {
    yield* writeJsonAtomicEffect(options.outScorecardPath, scorecard).pipe(
      Effect.mapError(
        (err) =>
          new CompanyBenchError({
            code: "filesystem_error",
            message: `Failed to write scorecard to ${options.outScorecardPath}`,
            detail: String(err)
          })
      )
    )
  }

  return scorecard
})

// ---------------------------------------------------------------------------
// CLI Argument Parsing & Formatting (Pure helpers + Outer ManagedRuntime)
// ---------------------------------------------------------------------------

export interface ParsedCliArgs {
  readonly command: "mine" | "replay" | "elo" | "gate" | "rsi-probe" | "help"
  readonly fixture?: string | undefined
  readonly workspace?: string | undefined
  readonly out?: string | undefined
  readonly json: boolean
  readonly bootstrapSamples: number
  readonly seed: number
  readonly perspectiveTolerance: number
}

export const parseCliArgs = (argv: ReadonlyArray<string>): ParsedCliArgs => {
  const rawCmd = argv[0] ?? "help"
  const command: ParsedCliArgs["command"] =
    rawCmd === "mine" ||
    rawCmd === "replay" ||
    rawCmd === "elo" ||
    rawCmd === "gate" ||
    rawCmd === "rsi-probe"
      ? rawCmd
      : "help"

  let fixture: string | undefined
  let workspace: string | undefined
  let out: string | undefined
  let json = false
  let bootstrapSamples = 400
  let seed = 20261208
  let perspectiveTolerance = DEFAULT_PERSPECTIVE_TOLERANCE

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!
    const next = argv[i + 1]
    if (arg === "--fixture" && next !== undefined) {
      fixture = next
      i += 1
    } else if (arg === "--workspace" && next !== undefined) {
      workspace = next
      i += 1
    } else if (arg === "--out" && next !== undefined) {
      out = next
      i += 1
    } else if (arg === "--json") {
      json = true
    } else if (arg === "--bootstrap-samples" && next !== undefined) {
      const parsed = Number.parseInt(next, 10)
      if (Number.isFinite(parsed) && parsed > 0) bootstrapSamples = parsed
      i += 1
    } else if (arg === "--seed" && next !== undefined) {
      const parsed = Number.parseInt(next, 10)
      if (Number.isFinite(parsed)) seed = parsed
      i += 1
    } else if (arg === "--perspective-tolerance" && next !== undefined) {
      const parsed = Number.parseFloat(next)
      if (Number.isFinite(parsed) && parsed >= 0) perspectiveTolerance = parsed
      i += 1
    }
  }

  return {
    command,
    fixture,
    workspace,
    out,
    json,
    bootstrapSamples,
    seed,
    perspectiveTolerance
  }
}

export const formatScorecardSummary = (sc: CompanyBenchScorecard): string => {
  const pct = (n: number): string => `${(n * 100).toFixed(1)}%`
  const lines: Array<string> = [
    `=== Company Agent Bench Scorecard (${sc.run_id}) ===`,
    `Source: ${sc.source}`,
    `Sanitization Audit: ${sc.sanitization_audit.passed ? "PASS" : "FAIL"} (${sc.sanitization_audit.total_records_scanned} records scanned, ${sc.sanitization_audit.redacted_count} redacted, ${sc.sanitization_audit.leaked_secrets} secrets / ${sc.sanitization_audit.leaked_emails} emails / ${sc.sanitization_audit.leaked_tokens} tokens leaked)`,
    "",
    `--- Suite A: Verifiable Chronological Replay (${sc.suite_a.total_questions} questions: ${sc.suite_a.counts_by_kind.authorship} Authorship, ${sc.suite_a.counts_by_kind.mentions} Mentions, ${sc.suite_a.counts_by_kind.reply_matching} ReplyMatching) ---`,
    `  SimpleChronologicalSearch : overall=${pct(sc.suite_a.simple_search.overall_acc)} | auth=${pct(sc.suite_a.simple_search.authorship_acc)} | mentions=${pct(sc.suite_a.simple_search.mentions_acc)} (own=${pct(sc.suite_a.simple_search.mentions_by_bucket_acc.ownership_expertise)}, curr=${pct(sc.suite_a.simple_search.mentions_by_bucket_acc.current_involvement)}, persp=${pct(sc.suite_a.simple_search.mentions_by_bucket_acc.perspective_collaboration)}) | reply_match=${pct(sc.suite_a.simple_search.reply_matching_acc)} | leaks=${sc.suite_a.simple_search.future_leakage_violations}`,
    `  OpenAgentsMemoryHarness   : overall=${pct(sc.suite_a.openagents_memory.overall_acc)} | auth=${pct(sc.suite_a.openagents_memory.authorship_acc)} | mentions=${pct(sc.suite_a.openagents_memory.mentions_acc)} (own=${pct(sc.suite_a.openagents_memory.mentions_by_bucket_acc.ownership_expertise)}, curr=${pct(sc.suite_a.openagents_memory.mentions_by_bucket_acc.current_involvement)}, persp=${pct(sc.suite_a.openagents_memory.mentions_by_bucket_acc.perspective_collaboration)}) | reply_match=${pct(sc.suite_a.openagents_memory.reply_matching_acc)} | leaks=${sc.suite_a.openagents_memory.future_leakage_violations}`,
    `  Retrieval Gate            : ${sc.suite_a.gate.passed ? "PASS" : "FAIL"} (overall_delta=${sc.suite_a.gate.overall_delta >= 0 ? "+" : ""}${(sc.suite_a.gate.overall_delta * 100).toFixed(1)}pp, perspective_delta=${sc.suite_a.gate.perspective_delta >= 0 ? "+" : ""}${(sc.suite_a.gate.perspective_delta * 100).toFixed(1)}pp)`,
    ...(sc.suite_a.gate.failure_reasons.length > 0
      ? sc.suite_a.gate.failure_reasons.map((r) => `    FAIL REASON: ${r}`)
      : []),
    "",
    `--- Suite B: Context-Bank Colleague Elo (${sc.suite_b.snapshot_count} snapshots, anchor ${sc.suite_b.anchor_candidate}=${sc.suite_b.anchor_elo}, ${sc.suite_b.bootstrap_samples} bootstrap resamples) ---`,
    ...sc.suite_b.rankings.map(
      (r) =>
        `  ${r.candidate_id.padEnd(28)} Elo=${r.elo.toFixed(1).padStart(6)} [95% CI: ${r.ci_low.toFixed(1)}, ${r.ci_high.toFixed(1)}] | vs_real=${pct(r.win_rate_vs_real).padStart(5)} | $/1k=$${r.usd_per_1k_replies.toFixed(2).padStart(5)}${r.is_pareto_optimal ? " [PARETO]" : ""}`
    ),
    `  Cost Pareto Frontier      : ${sc.suite_b.cost_pareto_frontier.join(", ")}`,
    `  Surface-Equalized Flags   : ${sc.suite_b.surface_equalization.style_hacking_flagged.length > 0 ? sc.suite_b.surface_equalization.style_hacking_flagged.join(", ") : "none"}`,
    "",
    "--- Blind Behavior Grader (Assistant Habits vs Colleague Behaviors vs Context Selection) ---",
    ...sc.suite_b.blind_behavior.map(
      (b) =>
        `  ${b.candidate_id.padEnd(28)} assist=${pct(b.assistant_habits.composite_rate).padStart(5)} (recap=${pct(b.assistant_habits.recap_rate)}, dec=${pct(b.assistant_habits.group_decision_rate)}, hold=${pct(b.assistant_habits.reflexive_holdoff_rate)}) | coll=${pct(b.colleague_behaviors.composite_rate).padStart(5)} | extr=${b.context_bank_selection.extraneous_ideas_per_msg.toFixed(2)} | cov=${b.context_bank_selection.teammate_ideas_covered_pct.toFixed(1)}% | call=${b.context_bank_selection.same_call_pct.toFixed(1)}%`
    ),
    "",
    `OVERALL GATE: ${sc.overall_passed ? "PASS" : "FAIL"}`
  ]
  return lines.join("\n")
}

const resolveBenchRootDir = (): string => {
  const here = fileURLToPath(new URL(".", import.meta.url))
  return here.replace(/\/tools\/?$/, "")
}

export const runCliEffect = Effect.fn("CompanyBench.runCli")(function*(
  argv: ReadonlyArray<string>,
  benchRootDir?: string,
  stdinText?: string
) {
  const args = parseCliArgs(argv)
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const rootDir = benchRootDir ?? resolveBenchRootDir()

  if (args.command === "rsi-probe" || (argv.length === 0 && isLikelyRsiProbeStdin(stdinText))) {
    return yield* runRsiOperatorProbeEffect(stdinText ?? "", rootDir)
  }

  if (args.command === "help") {
    return {
      exitCode: 0,
      output: [
        "Usage: evals/company-agent-bench/run.sh <mine|replay|elo|gate> [options]",
        "",
        "Options:",
        "  --fixture <name>             Fixture under evals/company-agent-bench/fixtures/<name>",
        "  --workspace <dir>            Directory containing workspace.json",
        "  --out <path>                 Write output JSON artifact to path",
        "  --json                       Emit full JSON payload to stdout",
        "  --bootstrap-samples <n>      Bootstrap resamples for Elo 95% CI (default: 400)",
        "  --seed <n>                   Deterministic PRNG seed (default: 20261208)",
        "  --perspective-tolerance <f>  Max perspective_collaboration regression (default: 0.02)"
      ].join("\n")
    }
  }

  const workspaceDir =
    args.workspace !== undefined
      ? args.workspace
      : args.fixture !== undefined
        ? path.join(rootDir, "fixtures", args.fixture)
        : path.join(rootDir, "fixtures", "synthetic-acme-workspace")

  const sourceLabel =
    args.fixture !== undefined ? `fixture:${args.fixture}` : workspaceDir

  if (args.command === "mine") {
    const workspace = yield* loadWorkspaceExportEffect(workspaceDir)
    const replay = yield* mineReplayQuestionsEffect(workspace)
    const cb = yield* mineContextBankEffect(workspace)
    if (args.out !== undefined) {
      yield* fs.makeDirectory(args.out, { recursive: true }).pipe(
        Effect.mapError(
          (err) =>
            new CompanyBenchError({
              code: "filesystem_error",
              message: `Failed to create output dir ${args.out}`,
              detail: String(err)
            })
        )
      )
      yield* writeJsonAtomicEffect(
        path.join(args.out, "replay-questions.json"),
        replay.questionSet
      ).pipe(
        Effect.mapError(
          (err) =>
            new CompanyBenchError({
              code: "filesystem_error",
              message: "Failed to write replay-questions.json",
              detail: String(err)
            })
        )
      )
      yield* writeJsonAtomicEffect(
        path.join(args.out, "context-bank.json"),
        cb.contextBankSet
      ).pipe(
        Effect.mapError(
          (err) =>
            new CompanyBenchError({
              code: "filesystem_error",
              message: "Failed to write context-bank.json",
              detail: String(err)
            })
        )
      )
    }
    const payload = {
      source: sourceLabel,
      replay_questions: replay.questionSet.questions.length,
      context_bank_snapshots: cb.contextBankSet.snapshots.length,
      sanitization_passed: replay.audit.passed && cb.audit.passed
    }
    return {
      exitCode: payload.sanitization_passed ? 0 : 1,
      output: args.json
        ? JSON.stringify(payload, null, 2)
        : `Mined ${payload.replay_questions} Suite A questions and ${payload.context_bank_snapshots} Suite B snapshots from ${sourceLabel} (sanitization=${payload.sanitization_passed ? "PASS" : "FAIL"}).`
    }
  }

  const scorecard = yield* runCompanyBenchGateEffect({
    workspaceDir,
    sourceLabel,
    perspectiveTolerance: args.perspectiveTolerance,
    bootstrapSamples: args.bootstrapSamples,
    seed: args.seed,
    outScorecardPath: args.out
  })

  if (args.command === "replay") {
    const payload = scorecard.suite_a
    return {
      exitCode: scorecard.suite_a.gate.passed ? 0 : 1,
      output: args.json
        ? JSON.stringify(payload, null, 2)
        : formatScorecardSummary(scorecard)
    }
  }

  if (args.command === "elo") {
    const payload = scorecard.suite_b
    return {
      exitCode: 0,
      output: args.json
        ? JSON.stringify(payload, null, 2)
        : formatScorecardSummary(scorecard)
    }
  }

  return {
    exitCode: scorecard.overall_passed ? 0 : 1,
    output: args.json
      ? JSON.stringify(scorecard, null, 2)
      : formatScorecardSummary(scorecard)
  }
})

// Outer process boundary: single ManagedRuntime, cleanly disposed on exit (§12.1)
const isMainModule = (): boolean => {
  if (import.meta.main === true) return true
  const entry = process.argv[1]
  if (!entry) return false
  const selfPath = fileURLToPath(import.meta.url)
  return (
    selfPath === entry ||
    entry.replace(/\\/g, "/").endsWith("/evals/company-agent-bench/tools/cli.ts")
  )
}

if (isMainModule()) {
  const stderrLogger = Logger.make(({ logLevel, message }) => {
    const rendered = Array.isArray(message) ? message.map(String).join(" ") : String(message)
    process.stderr.write(`[${logLevel}] ${rendered}\n`)
  })
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      NodePersistenceLayer,
      ApiHttpClientFetchLayer,
      Logger.layer([stderrLogger])
    )
  )
  const readOptionalPipedStdinEffect: Effect.Effect<string | undefined> =
    (process.argv.length <= 2 && !process.stdin.isTTY) || process.argv[2] === "rsi-probe"
      ? Effect.callback<string | undefined>((resume) => {
          let buf = ""
          let settled = false
          process.stdin.setEncoding("utf8")
          process.stdin.on("data", (chunk: string) => {
            if (buf.length < 131_072) buf += chunk
          })
          process.stdin.on("end", () => {
            if (settled) return
            settled = true
            resume(Effect.succeed(buf))
          })
          process.stdin.on("error", () => {
            if (settled) return
            settled = true
            resume(Effect.succeed(undefined))
          })
        })
      : Effect.succeed(undefined)

  void runtime
    .runPromise(
      Effect.flatMap(readOptionalPipedStdinEffect, (stdinText) =>
        runCliEffect(process.argv.slice(2), undefined, stdinText)
      ).pipe(
        Effect.catchTag("CompanyBenchError", (err) =>
          Effect.succeed({
            exitCode: 1,
            output: `CompanyBenchError [${err.code}]: ${err.message}${err.detail ? `\n${err.detail}` : ""}`
          })
        )
      )
    )
    .then((res) => {
      process.stdout.write(`${res.output}\n`)
      process.exitCode = res.exitCode
    })
    .finally(() => runtime.dispose())
}
