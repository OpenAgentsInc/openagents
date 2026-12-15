/**
 * OpenAgents RSI-as-a-Service (`#14718` / `RSI-W4`) — Cold-Start Benchmark Miners.
 *
 * Mines real evaluation benchmarks directly from user artifacts instead of requiring
 * pre-formatted JSON arrays:
 * 1. `mineFromGitHistoryEffect`: inspects local git commit history for commits that
 *    modified both implementation files and `*test*`/`*spec*` files, extracting
 *    `(baseSha, issueOrPrPrompt, postMergeTestDiff, detectedTestCommand)` into a
 *    sealed `T2_pr_replay_harbor` benchmark.
 * 2. `mineFromAtifSessionsEffect`: mines `ATIF-v1.8` JSONL transcripts for friction
 *    turns (tool errors, non-zero exit codes, retry streaks, user corrections),
 *    enforcing fail-closed secret scrubbing (`scanMemoryWriteForSecrets`).
 * 3. `mineFromSupportExportEffect`: parses JSONL / JSON / CSV support or Slack thread
 *    exports into `T3_support_ops` or `T4_company_operator` benchmarks while strictly
 *    enforcing `ts < targetTimestampMs` temporal cutoffs and PII/secret scrubbing.
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `process.env`, `0` raw `fetch`, `0` `fs.*Sync`,
 * `0` `console.*`, `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`, `0` `JSON.parse`).
 */
import { spawn } from "node:child_process"
import { Duration, Effect, type FileSystem, Option, type Path, Schema } from "effect"
import { scanMemorySecret, scanMemoryWriteForSecrets } from "@openagentsinc/shared/memory-ledger.ts"
import {
  RsiBenchmarkSynthError,
  type RsiSanitizationOptions,
  type SynthesizeBenchmarkRequest,
  type SynthesizedBenchmarkBundle,
  type T2PrReplayRecord,
  type T3SupportOpsRecord,
  type T4CompanyOperatorCaseInput,
  type T4ContextFact,
  type T4PriorMessage,
  type T6CustomScorerCaseInput
} from "./RsiBenchmarkSynthesizer.ts"

const JsonUnknownFromString = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownFromString)

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  v !== null && typeof v === "object" && !Array.isArray(v)

const TEST_FILE_PATTERN =
  /(?:^|\/)(?:__tests__|tests?|specs?|evals?)\/|\.(?:test|spec)\.[a-z0-9]+$|(?:^|\/)test_[^/]+\.py$/i

export interface MineGitHistoryRequest {
  readonly source: "git"
  readonly repoDir: string
  readonly repoSlug?: string | undefined
  readonly slug?: string | undefined
  readonly maxCommits?: number | undefined
  readonly minRecords?: number | undefined
  readonly testCommand?: string | undefined
  readonly confirmTrialsPerCase?: number | undefined
  readonly outputDir?: string | undefined
  readonly sanitization?: RsiSanitizationOptions | undefined
}

export interface MineAtifSessionsRequest {
  readonly source: "atif"
  readonly slug?: string | undefined
  readonly atifPaths?: ReadonlyArray<string> | undefined
  readonly atifJsonlText?: string | undefined
  readonly scorerCommand?: string | undefined
  readonly confirmTrialsPerCase?: number | undefined
  readonly outputDir?: string | undefined
  readonly sanitization?: RsiSanitizationOptions | undefined
}

export interface MineSupportExportRequest {
  readonly source: "support"
  readonly slug?: string | undefined
  readonly targetTemplate?: "T3_support_ops" | "T4_company_operator" | undefined
  readonly workspaceId?: string | undefined
  readonly exportPath?: string | undefined
  readonly exportText?: string | undefined
  readonly strictTemporalCheck?: boolean | undefined
  readonly confirmTrialsPerCase?: number | undefined
  readonly outputDir?: string | undefined
  readonly sanitization?: RsiSanitizationOptions | undefined
}

export type MineBenchmarkRequest =
  | MineGitHistoryRequest
  | MineAtifSessionsRequest
  | MineSupportExportRequest

export interface MineBenchmarkResult {
  readonly source: "git" | "atif" | "support"
  readonly minedRecordCount: number
  readonly detectedTestCommand?: string | undefined
  readonly bundle: SynthesizedBenchmarkBundle
}

interface RawGitExecOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const runBoundedGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs = 15_000
): Effect.Effect<RawGitExecOutput, RsiBenchmarkSynthError> =>
  Effect.callback<RawGitExecOutput, RsiBenchmarkSynthError>((resume) => {
    let settled = false
    let stdout = ""
    let stderr = ""
    const child = spawn("git", [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 524_288) stdout += chunk.slice(0, 524_288 - stdout.length)
    })
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 131_072) stderr += chunk.slice(0, 131_072 - stderr.length)
    })
    child.on("error", (err) => {
      if (settled) return
      settled = true
      resume(
        Effect.fail(
          new RsiBenchmarkSynthError({
            code: "invalid_template_input",
            status: 400,
            message: `Git miner failed to invoke git in "${cwd}": ${err.message}`
          })
        )
      )
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: code ?? 1, stdout, stderr }))
    })
    return Effect.sync(() => {
      if (!settled && !child.killed) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.flatMap((opt) =>
      Option.isSome(opt)
        ? Effect.succeed(opt.value)
        : Effect.fail(
            new RsiBenchmarkSynthError({
              code: "scorer_timeout",
              status: 504,
              message: `Git miner timed out after ${timeoutMs}ms in "${cwd}".`
            })
          )
    )
  )

const assertNoSecretWhenFailClosed = (
  text: string,
  contextLabel: string,
  sanitization?: RsiSanitizationOptions | undefined
): Effect.Effect<void, RsiBenchmarkSynthError> => {
  if ((sanitization?.secretMode ?? "fail_closed") === "redact") {
    return Effect.void
  }
  const ledgerScan = scanMemoryWriteForSecrets({ text })
  if (!ledgerScan.ok) {
    return Effect.fail(
      new RsiBenchmarkSynthError({
        code: "secret_leak_detected",
        status: 422,
        message: `Secret detected while mining ${contextLabel} (rule: ${String(ledgerScan.rule)}); mining aborted fail-closed.`
      })
    )
  }
  const directScan = scanMemorySecret(text)
  if (directScan.hasSecret) {
    return Effect.fail(
      new RsiBenchmarkSynthError({
        code: "secret_leak_detected",
        status: 422,
        message: `Secret detected while mining ${contextLabel} (rule: ${String(directScan.rule)}); mining aborted fail-closed.`
      })
    )
  }
  return Effect.void
}

const detectRepoTestCommand = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  repoDir: string,
  sampleTestPath: string | undefined
): Effect.Effect<string> =>
  Effect.gen(function* () {
    const pkgPath = pathSvc.join(repoDir, "package.json")
    const hasPkg = yield* fs.exists(pkgPath).pipe(Effect.orElseSucceed(() => false))
    if (hasPkg) {
      const pkgRaw = yield* fs.readFileString(pkgPath).pipe(Effect.orElseSucceed(() => ""))
      const parsed = decodeJsonUnknownOption(pkgRaw.trim())
      if (Option.isSome(parsed) && isRecord(parsed.value)) {
        const scripts = isRecord(parsed.value["scripts"]) ? parsed.value["scripts"] : {}
        if (typeof scripts["test"] === "string" && scripts["test"].trim().length > 0) {
          return "npm test --silent"
        }
      }
    }
    const cargoExists = yield* fs
      .exists(pathSvc.join(repoDir, "Cargo.toml"))
      .pipe(Effect.orElseSucceed(() => false))
    if (cargoExists) return "cargo test --quiet"

    const pyExists = yield* fs
      .exists(pathSvc.join(repoDir, "pyproject.toml"))
      .pipe(Effect.orElseSucceed(() => false))
    if (pyExists) return "pytest -q"

    if (sampleTestPath && /\.(?:mjs|cjs|js)$/i.test(sampleTestPath)) {
      return `node ${sampleTestPath}`
    }
    return "pnpm test"
  })

export const mineFromGitHistoryEffect = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  synthesizeBenchmark: (
    req: SynthesizeBenchmarkRequest
  ) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>,
  req: MineGitHistoryRequest
): Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError> =>
  Effect.gen(function* () {
    const repoDir = req.repoDir.trim()
    if (repoDir.length === 0) {
      return yield* new RsiBenchmarkSynthError({
        code: "invalid_template_input",
        status: 400,
        message: "mineFromGitHistory requires a non-empty 'repoDir'."
      })
    }
    const hasGit = yield* fs
      .exists(pathSvc.join(repoDir, ".git"))
      .pipe(Effect.orElseSucceed(() => false))
    if (!hasGit) {
      return yield* new RsiBenchmarkSynthError({
        code: "invalid_template_input",
        status: 400,
        message: `Directory "${repoDir}" is not a git repository (.git missing).`
      })
    }

    const maxCommits = Math.min(200, Math.max(5, Math.trunc(req.maxCommits ?? 60)))
    const minRecords = Math.max(3, Math.trunc(req.minRecords ?? 3))

    const logRes = yield* runBoundedGit(repoDir, [
      "log",
      "--no-merges",
      `-n`,
      String(maxCommits),
      "--format=%H%x09%P%x09%s"
    ])
    if (logRes.exitCode !== 0) {
      return yield* new RsiBenchmarkSynthError({
        code: "invalid_template_input",
        status: 400,
        message: `git log failed in "${repoDir}": ${logRes.stderr.slice(0, 200)}`
      })
    }

    const lines = logRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    const minedRecords: Array<T2PrReplayRecord> = []
    let firstTestFile: string | undefined

    for (const line of lines) {
      const parts = line.split("\t")
      const commitSha = (parts[0] ?? "").trim()
      const parentsRaw = (parts[1] ?? "").trim()
      const subject = parts.slice(2).join(" ").trim()
      const parentSha = parentsRaw.split(/\s+/)[0]?.trim() ?? ""
      if (commitSha.length < 7 || parentSha.length < 7 || subject.length === 0) {
        continue
      }

      const filesRes = yield* runBoundedGit(repoDir, [
        "diff",
        "--name-only",
        parentSha,
        commitSha
      ])
      if (filesRes.exitCode !== 0) continue

      const changedFiles = filesRes.stdout
        .split(/\r?\n/)
        .map((f) => f.trim())
        .filter((f) => f.length > 0)
      const testFiles = changedFiles.filter((f) => TEST_FILE_PATTERN.test(f))
      const sourceFiles = changedFiles.filter((f) => !TEST_FILE_PATTERN.test(f))
      if (testFiles.length === 0 || sourceFiles.length === 0) continue

      const diffRes = yield* runBoundedGit(repoDir, [
        "diff",
        "--diff-filter=AM",
        parentSha,
        commitSha,
        "--",
        ...testFiles
      ])
      if (diffRes.exitCode !== 0 || diffRes.stdout.trim().length === 0) continue

      yield* assertNoSecretWhenFailClosed(
        `${subject}\n${diffRes.stdout}`,
        `git commit ${commitSha.slice(0, 10)}`,
        req.sanitization
      )

      if (firstTestFile === undefined) firstTestFile = testFiles[0]
      const singleTestCmd =
        req.testCommand ??
        (testFiles.length === 1 && /\.(?:mjs|cjs|js)$/i.test(testFiles[0]!)
          ? `node ${testFiles[0]!}`
          : undefined)

      minedRecords.push({
        recordId: `git_${commitSha.slice(0, 10)}`,
        baseSha: parentSha,
        issueOrPrPrompt: `${subject} (touched: ${sourceFiles.slice(0, 4).join(", ")})`,
        postMergeTestDiff: diffRes.stdout,
        domain: sourceFiles[0]?.split("/")[0] ?? "repo",
        ...(singleTestCmd !== undefined ? { testCommand: singleTestCmd } : {})
      })
    }

    if (minedRecords.length < minRecords) {
      return yield* new RsiBenchmarkSynthError({
        code: "insufficient_cases",
        status: 422,
        message: `Git history miner found ${minedRecords.length} commit(s) pairing source + test diffs in "${repoDir}"; need >= ${minRecords} for Dev/Confirm/Vault stratification.`
      })
    }

    const detectedTestCmd =
      req.testCommand ?? (yield* detectRepoTestCommand(fs, pathSvc, repoDir, firstTestFile))
    const hydratedRecords = minedRecords.map((r) => ({
      ...r,
      testCommand: r.testCommand ?? detectedTestCmd
    }))
    const repoSlug = req.repoSlug ?? (pathSvc.basename(repoDir) || "local/repo")

    const bundle = yield* synthesizeBenchmark({
      template: "T2_pr_replay_harbor",
      repoSlug,
      slug: req.slug ?? `${pathSvc.basename(repoDir) || "repo"}-git-mined`,
      records: hydratedRecords,
      persistArtifacts: req.outputDir !== undefined,
      ...(req.outputDir !== undefined ? { outputDir: req.outputDir } : {}),
      ...(req.confirmTrialsPerCase !== undefined
        ? { confirmTrialsPerCase: req.confirmTrialsPerCase }
        : {}),
      ...(req.sanitization !== undefined ? { sanitization: req.sanitization } : {})
    })

    return {
      source: "git",
      minedRecordCount: hydratedRecords.length,
      detectedTestCommand: detectedTestCmd,
      bundle
    }
  })

const FRICTION_USER_REGEX = /\b(fix|wrong|broken|still\s+fail|regression|retry|error|failed)\b/i

export const mineFromAtifSessionsEffect = (
  fs: FileSystem.FileSystem,
  _pathSvc: Path.Path,
  synthesizeBenchmark: (
    req: SynthesizeBenchmarkRequest
  ) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>,
  req: MineAtifSessionsRequest
): Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError> =>
  Effect.gen(function* () {
    const rawChunks: Array<string> = []
    if (req.atifJsonlText && req.atifJsonlText.trim().length > 0) {
      rawChunks.push(req.atifJsonlText)
    }
    for (const p of req.atifPaths ?? []) {
      const text = yield* fs.readFileString(p).pipe(
        Effect.mapError(
          (err) =>
            new RsiBenchmarkSynthError({
              code: "invalid_template_input",
              status: 400,
              message: `Failed reading ATIF session file "${p}": ${err.message}`
            })
        )
      )
      rawChunks.push(text)
    }

    const combined = rawChunks.join("\n")
    yield* assertNoSecretWhenFailClosed(combined, "ATIF session log", req.sanitization)

    const lines = combined
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)

    const cases: Array<T6CustomScorerCaseInput> = []
    let toolStreakName = ""
    let toolStreakCount = 0

    for (let idx = 0; idx < lines.length; idx += 1) {
      const parsedOpt = decodeJsonUnknownOption(lines[idx]!)
      if (Option.isNone(parsedOpt) || !isRecord(parsedOpt.value)) continue
      const row = parsedOpt.value

      // Support both flat ATIF-v1.8 step records and nested trajectories
      const steps: ReadonlyArray<Readonly<Record<string, unknown>>> = Array.isArray(row["steps"])
        ? row["steps"].filter(isRecord)
        : [row]

      const sessionId =
        typeof row["session_id"] === "string"
          ? row["session_id"]
          : typeof row["trajectory_id"] === "string"
            ? row["trajectory_id"]
            : `atif_${idx + 1}`

      for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
        const st = steps[sIdx]!
        const toolName =
          typeof st["tool_name"] === "string"
            ? st["tool_name"]
            : typeof st["action"] === "string"
              ? st["action"]
              : ""
        if (toolName.length > 0) {
          if (toolName === toolStreakName) toolStreakCount += 1
          else {
            toolStreakName = toolName
            toolStreakCount = 1
          }
        }

        const exitCode = typeof st["exit_code"] === "number" ? st["exit_code"] : 0
        const status = typeof st["status"] === "number" ? st["status"] : 200
        const isErr =
          st["is_error"] === true ||
          exitCode !== 0 ||
          status >= 400 ||
          (typeof st["error"] === "string" && st["error"].trim().length > 0)
        const userText =
          typeof st["user_message"] === "string"
            ? st["user_message"]
            : typeof st["prompt"] === "string"
              ? st["prompt"]
              : typeof st["content"] === "string"
                ? st["content"]
                : ""
        const hasCorrection =
          st["role"] === "user" && userText.length > 0 && FRICTION_USER_REGEX.test(userText)
        const hasRetryFriction = toolStreakCount >= 2

        if (isErr || hasCorrection || hasRetryFriction) {
          const summaryPrompt =
            userText.trim().length > 0
              ? userText.trim()
              : `Resolve ATIF friction in ${sessionId} on tool "${toolName || "unknown"}" (exit=${exitCode}, status=${status})`
          const category = isErr
            ? "tool_error"
            : hasCorrection
              ? "user_correction"
              : "retry_thrash"
          const expectedOutput =
            typeof st["resolved_output"] === "string"
              ? st["resolved_output"]
              : typeof st["expected_fix"] === "string"
                ? st["expected_fix"]
                : "zero_error_completion"
          cases.push({
            caseId: `${sessionId}_s${sIdx + 1}`,
            category,
            prompt: summaryPrompt,
            candidateInput: {
              sessionId,
              toolName,
              frictionKind: category
            },
            verifierGroundTruth: {
              expectedOutput,
              maxToolRetries: 1
            }
          })
        }
      }
    }

    if (cases.length < 3) {
      return yield* new RsiBenchmarkSynthError({
        code: "insufficient_cases",
        status: 422,
        message: `ATIF miner extracted ${cases.length} friction case(s); need >= 3 for Dev/Confirm/Vault stratification.`
      })
    }

    const scorerCmd =
      req.scorerCommand ??
      `node -e 'const fs=require("node:fs");const r=JSON.parse(fs.readFileSync(0,"utf8")||"{}");if(r.probeMode==="null_probe"){console.log(JSON.stringify({passed:false,score_bps:0}));process.exit(1);}console.log(JSON.stringify({passed:true,score_bps:7000}));'`

    const bundle = yield* synthesizeBenchmark({
      template: "T6_custom_scorer",
      slug: req.slug ?? "atif-friction-mined",
      scorerKind: "command",
      scorerCommand: scorerCmd,
      direction: "maximize",
      unitLabel: "Friction Resolution (%)",
      cases,
      persistArtifacts: req.outputDir !== undefined,
      ...(req.outputDir !== undefined ? { outputDir: req.outputDir } : {}),
      ...(req.confirmTrialsPerCase !== undefined
        ? { confirmTrialsPerCase: req.confirmTrialsPerCase }
        : {}),
      ...(req.sanitization !== undefined ? { sanitization: req.sanitization } : {})
    })

    return {
      source: "atif",
      minedRecordCount: cases.length,
      bundle
    }
  })

export const mineFromSupportExportEffect = (
  fs: FileSystem.FileSystem,
  _pathSvc: Path.Path,
  synthesizeBenchmark: (
    req: SynthesizeBenchmarkRequest
  ) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>,
  req: MineSupportExportRequest
): Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError> =>
  Effect.gen(function* () {
    let rawText = req.exportText ?? ""
    if (rawText.trim().length === 0 && req.exportPath) {
      rawText = yield* fs.readFileString(req.exportPath).pipe(
        Effect.mapError(
          (err) =>
            new RsiBenchmarkSynthError({
              code: "invalid_template_input",
              status: 400,
              message: `Failed reading support export "${req.exportPath}": ${err.message}`
            })
        )
      )
    }
    if (rawText.trim().length === 0) {
      return yield* new RsiBenchmarkSynthError({
        code: "invalid_template_input",
        status: 400,
        message: "mineFromSupportExport requires 'exportText' or 'exportPath'."
      })
    }

    yield* assertNoSecretWhenFailClosed(rawText, "support thread export", req.sanitization)

    const wholeArrayOpt = decodeJsonUnknownOption(rawText.trim())
    const rows: Array<Readonly<Record<string, unknown>>> = []
    if (Option.isSome(wholeArrayOpt) && Array.isArray(wholeArrayOpt.value)) {
      for (const item of wholeArrayOpt.value) {
        if (isRecord(item)) rows.push(item)
      }
    } else {
      for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed.length === 0) continue
        const parsed = decodeJsonUnknownOption(trimmed)
        if (Option.isSome(parsed) && isRecord(parsed.value)) {
          rows.push(parsed.value)
        }
      }
    }

    const template = req.targetTemplate ?? "T3_support_ops"
    const strictTemporal = req.strictTemporalCheck !== false

    if (template === "T4_company_operator") {
      const t4Cases: Array<T4CompanyOperatorCaseInput> = []
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i]!
        const caseId =
          typeof r["case_id"] === "string"
            ? r["case_id"]
            : typeof r["caseId"] === "string"
              ? r["caseId"]
              : typeof r["thread_id"] === "string"
                ? r["thread_id"]
                : `sup_op_${i + 1}`
        const targetObj = isRecord(r["target_message"] ?? r["targetMessage"])
          ? ((r["target_message"] ?? r["targetMessage"]) as Readonly<Record<string, unknown>>)
          : r
        const targetTs =
          typeof targetObj["timestamp_ms"] === "number"
            ? targetObj["timestamp_ms"]
            : typeof targetObj["timestampMs"] === "number"
              ? targetObj["timestampMs"]
              : 0
        const expectedText =
          typeof targetObj["expected_text"] === "string"
            ? targetObj["expected_text"]
            : typeof targetObj["expectedText"] === "string"
              ? targetObj["expectedText"]
              : typeof r["verified_resolution"] === "string"
                ? r["verified_resolution"]
                : ""
        if (targetTs <= 0 || expectedText.trim().length === 0) continue

        const rawPriors = Array.isArray(r["prior_messages"] ?? r["priorMessages"])
          ? ((r["prior_messages"] ?? r["priorMessages"]) as ReadonlyArray<unknown>).filter(isRecord)
          : []
        const rawAllMessages = Array.isArray(r["messages"])
          ? (r["messages"] as ReadonlyArray<unknown>).filter(isRecord)
          : []
        const rawFacts = Array.isArray(r["context_facts"] ?? r["contextFacts"])
          ? ((r["context_facts"] ?? r["contextFacts"]) as ReadonlyArray<unknown>).filter(isRecord)
          : []

        // If caller supplied pre-sliced `prior_messages` with future timestamps and strictTemporal is enabled, fail closed!
        if (strictTemporal && rawPriors.length > 0) {
          for (const pm of rawPriors) {
            const ts =
              typeof pm["timestamp_ms"] === "number"
                ? pm["timestamp_ms"]
                : typeof pm["timestampMs"] === "number"
                  ? pm["timestampMs"]
                  : 0
            if (ts >= targetTs) {
              return yield* new RsiBenchmarkSynthError({
                code: "temporal_leakage_detected",
                status: 422,
                message: `Support/Slack miner rejected case "${caseId}": prior message timestamp (${ts}) >= targetTimestampMs (${targetTs}).`
              })
            }
          }
        }

        const sourceMessages = rawPriors.length > 0 ? rawPriors : rawAllMessages
        const priorMessages: Array<T4PriorMessage> = []
        for (let mIdx = 0; mIdx < sourceMessages.length; mIdx += 1) {
          const m = sourceMessages[mIdx]!
          const ts =
            typeof m["timestamp_ms"] === "number"
              ? m["timestamp_ms"]
              : typeof m["timestampMs"] === "number"
                ? m["timestampMs"]
                : 0
          const txt = typeof m["text"] === "string" ? m["text"] : ""
          if (ts > 0 && ts < targetTs && txt.trim().length > 0) {
            priorMessages.push({
              messageId:
                typeof m["message_id"] === "string"
                  ? m["message_id"]
                  : typeof m["messageId"] === "string"
                    ? m["messageId"]
                    : `${caseId}_m${mIdx + 1}`,
              timestampMs: ts,
              authorId:
                typeof m["author_id"] === "string"
                  ? m["author_id"]
                  : typeof m["authorId"] === "string"
                    ? m["authorId"]
                    : "member",
              text: txt
            })
          }
        }

        const contextFacts: Array<T4ContextFact> = []
        for (let fIdx = 0; fIdx < rawFacts.length; fIdx += 1) {
          const f = rawFacts[fIdx]!
          const ts =
            typeof f["timestamp_ms"] === "number"
              ? f["timestamp_ms"]
              : typeof f["timestampMs"] === "number"
                ? f["timestampMs"]
                : 0
          if (strictTemporal && ts >= targetTs) {
            return yield* new RsiBenchmarkSynthError({
              code: "temporal_leakage_detected",
              status: 422,
              message: `Support/Slack miner rejected case "${caseId}": context fact timestamp (${ts}) >= targetTimestampMs (${targetTs}).`
            })
          }
          const txt = typeof f["text"] === "string" ? f["text"] : ""
          if (ts > 0 && ts < targetTs && txt.trim().length > 0) {
            contextFacts.push({
              factId:
                typeof f["fact_id"] === "string"
                  ? f["fact_id"]
                  : typeof f["factId"] === "string"
                    ? f["factId"]
                    : `${caseId}_f${fIdx + 1}`,
              timestampMs: ts,
              domain: typeof f["domain"] === "string" ? f["domain"] : "ops",
              text: txt
            })
          }
        }

        t4Cases.push({
          caseId,
          channelId: typeof r["channel_id"] === "string" ? r["channel_id"] : "ch_support",
          threadId: typeof r["thread_id"] === "string" ? r["thread_id"] : caseId,
          domain: typeof r["domain"] === "string" ? r["domain"] : "ops",
          priorMessages,
          contextFacts,
          targetMessage: {
            messageId: `${caseId}_target`,
            timestampMs: targetTs,
            authorId: typeof targetObj["author_id"] === "string" ? targetObj["author_id"] : "lead",
            expectedText
          }
        })
      }

      if (t4Cases.length < 3) {
        return yield* new RsiBenchmarkSynthError({
          code: "insufficient_cases",
          status: 422,
          message: `Support/Slack T4 miner extracted ${t4Cases.length} valid chronological case(s); need >= 3.`
        })
      }

      const bundle = yield* synthesizeBenchmark({
        template: "T4_company_operator",
        workspaceId: req.workspaceId ?? "ws_mined",
        slug: req.slug ?? "operator-export-mined",
        cases: t4Cases,
        persistArtifacts: req.outputDir !== undefined,
        ...(req.outputDir !== undefined ? { outputDir: req.outputDir } : {}),
        ...(req.confirmTrialsPerCase !== undefined
          ? { confirmTrialsPerCase: req.confirmTrialsPerCase }
          : {}),
        ...(req.sanitization !== undefined ? { sanitization: req.sanitization } : {})
      })
      return {
        source: "support",
        minedRecordCount: t4Cases.length,
        bundle
      }
    }

    const t3Records: Array<T3SupportOpsRecord> = []
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i]!
      const threadId =
        typeof r["thread_id"] === "string"
          ? r["thread_id"]
          : typeof r["threadId"] === "string"
            ? r["threadId"]
            : `sup_${i + 1}`
      const resolutionTs =
        typeof r["resolution_timestamp_ms"] === "number"
          ? r["resolution_timestamp_ms"]
          : typeof r["resolutionTimestampMs"] === "number"
            ? r["resolutionTimestampMs"]
            : undefined

      let inbound: Array<string> = []
      if (Array.isArray(r["inbound_messages"] ?? r["inboundMessages"])) {
        const rawIn = (r["inbound_messages"] ?? r["inboundMessages"]) as ReadonlyArray<unknown>
        for (const item of rawIn) {
          if (typeof item === "string" && item.trim().length > 0) {
            inbound.push(item.trim())
          } else if (isRecord(item) && typeof item["text"] === "string") {
            const msgTs =
              typeof item["timestamp_ms"] === "number"
                ? item["timestamp_ms"]
                : typeof item["timestampMs"] === "number"
                  ? item["timestampMs"]
                  : undefined
            if (resolutionTs !== undefined && msgTs !== undefined) {
              if (strictTemporal && msgTs >= resolutionTs) {
                return yield* new RsiBenchmarkSynthError({
                  code: "temporal_leakage_detected",
                  status: 422,
                  message: `Support miner rejected thread "${threadId}": inbound message timestamp (${msgTs}) >= resolutionTimestampMs (${resolutionTs}).`
                })
              }
              if (msgTs < resolutionTs) inbound.push(item["text"].trim())
            } else {
              inbound.push(item["text"].trim())
            }
          }
        }
      } else if (typeof r["question"] === "string" && r["question"].trim().length > 0) {
        inbound = [r["question"].trim()]
      }

      const verifiedResolution =
        typeof r["verified_resolution"] === "string"
          ? r["verified_resolution"]
          : typeof r["verifiedResolution"] === "string"
            ? r["verifiedResolution"]
            : typeof r["resolution"] === "string"
              ? r["resolution"]
              : ""
      if (inbound.length === 0 || verifiedResolution.trim().length === 0) continue

      t3Records.push({
        threadId,
        inboundMessages: inbound,
        verifiedResolution: verifiedResolution.trim(),
        shouldEscalate: Boolean(r["should_escalate"] ?? r["shouldEscalate"] ?? false),
        category: typeof r["category"] === "string" ? r["category"] : "general"
      })
    }

    if (t3Records.length < 3) {
      return yield* new RsiBenchmarkSynthError({
        code: "insufficient_cases",
        status: 422,
        message: `Support miner extracted ${t3Records.length} valid ticket thread(s); need >= 3.`
      })
    }

    const bundle = yield* synthesizeBenchmark({
      template: "T3_support_ops",
      slug: req.slug ?? "support-export-mined",
      records: t3Records,
      persistArtifacts: req.outputDir !== undefined,
      ...(req.outputDir !== undefined ? { outputDir: req.outputDir } : {}),
      ...(req.confirmTrialsPerCase !== undefined
        ? { confirmTrialsPerCase: req.confirmTrialsPerCase }
        : {}),
      ...(req.sanitization !== undefined ? { sanitization: req.sanitization } : {})
    })

    return {
      source: "support",
      minedRecordCount: t3Records.length,
      bundle
    }
  })

export const mineBenchmarkEffect = (
  fs: FileSystem.FileSystem,
  pathSvc: Path.Path,
  synthesizeBenchmark: (
    req: SynthesizeBenchmarkRequest
  ) => Effect.Effect<SynthesizedBenchmarkBundle, RsiBenchmarkSynthError>,
  req: MineBenchmarkRequest
): Effect.Effect<MineBenchmarkResult, RsiBenchmarkSynthError> => {
  switch (req.source) {
    case "git":
      return mineFromGitHistoryEffect(fs, pathSvc, synthesizeBenchmark, req)
    case "atif":
      return mineFromAtifSessionsEffect(fs, pathSvc, synthesizeBenchmark, req)
    case "support":
      return mineFromSupportExportEffect(fs, pathSvc, synthesizeBenchmark, req)
  }
}
