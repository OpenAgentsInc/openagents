import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { Context, Data, Deferred, Duration, Effect, Fiber, Layer, Option, Redacted } from "effect"
import { buildChildProcessEnv, loadGoalVerifierEnvConfig } from "./ServerEnvConfig.ts"
import { serverFetchCompat } from "./http/effectHttp.ts"
import {
  buildFreshVerifierInput,
  clampMaxIterations,
  detectExternalActionClaims,
  detectReplyCommitOrPushClaim,
  GOAL_VERIFICATION_RECEIPT_KIND,
  isGoalBudgetExhausted,
  parseStageBVerdictResponse,
  redactSensitiveText,
  type ExternalActionClaim,
  type FreshVerifierInput,
  type GoalSpec,
  type GoalStatus,
  type GoalVerificationReport,
  type OracleCheckReceipt,
  type StageAResult,
  type StageBResult
} from "@openagentsinc/shared/goal-verification.ts"
import {
  reconcileSideEffects,
  type SideEffectLedgerEntry
} from "@openagentsinc/shared/side-effect-outbox.ts"

export {
  buildFreshVerifierInput,
  parseStageBVerdictResponse,
  type FreshVerifierInput
}

export const DEFAULT_VERIFY_COMMAND_TIMEOUT_MS = 60_000
export const DEFAULT_GIT_TIMEOUT_MS = 15_000
export const DEFAULT_VERIFIER_TIMEOUT_MS = 30_000
export const DEFAULT_VERIFIER_MODEL = "gemini-2.5-flash"

const MAX_CAPTURED_PROCESS_BYTES = 64 * 1024

export interface CommandExecutionResult {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
}

export type CommandRunner = (opts: {
  readonly command: string
  readonly cwd: string
  readonly timeoutMs: number
}) => Effect.Effect<CommandExecutionResult>

export type GitRunner = (opts: {
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly timeoutMs?: number | undefined
}) => Effect.Effect<CommandExecutionResult>

export interface StageBVerifierRunnerInput {
  readonly freshInput: FreshVerifierInput
  readonly readOnly: true
  readonly cwd?: string | undefined
}

export interface StageBVerifierRunnerOutput {
  readonly rawText: string
  readonly model?: string | undefined
  readonly readOnlyEnforced: boolean
}

export class GoalVerifierRunnerError extends Data.TaggedError("GoalVerifierRunnerError")<{
  readonly message: string
}> {
  constructor(message: string) {
    super({ message })
  }
}

export type StageBVerifierRunner = (
  input: StageBVerifierRunnerInput
) => Effect.Effect<StageBVerifierRunnerOutput, GoalVerifierRunnerError | Error>

export interface VerifyGoalParams {
  readonly spec: GoalSpec
  readonly iteration: number
  readonly cwd?: string | undefined
  readonly turnId?: string | undefined
  readonly assistantReply: string
  readonly turnEvents: ReadonlyArray<unknown>
  readonly spentUsd?: number | undefined
  readonly turnsUsed?: number | undefined
  readonly requireStageB?: boolean | undefined
  readonly commandTimeoutMs?: number | undefined
  readonly nowMs?: number | undefined
}

export interface GoalVerifierApi {
  readonly runStageA: (params: VerifyGoalParams) => Effect.Effect<StageAResult>
  readonly verify: (params: VerifyGoalParams) => Effect.Effect<GoalVerificationReport>
}

// ---- Default real OS subprocess runners (zero LLM trust) ----

const spawnCaptured = (
  bin: string,
  args: ReadonlyArray<string>,
  opts: {
    readonly cwd: string
    readonly timeoutMs: number
    readonly env?: NodeJS.ProcessEnv | undefined
  }
): Effect.Effect<CommandExecutionResult> =>
  Effect.gen(function*() {
    const startedAt = Date.now()
    const timeoutMs = Math.max(250, opts.timeoutMs)
    let stdout = ""
    let stderr = ""
    let timedOut = false

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(bin, [...args], {
        cwd: opts.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        ...(opts.env !== undefined ? { env: opts.env } : {})
      })
    } catch (err) {
      return {
        exitCode: 127,
        timedOut: false,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt
      }
    }

    const appendCapped = (cur: string, chunk: Buffer): string => {
      const text = chunk.toString("utf8")
      const combined = cur + text
      if (combined.length <= MAX_CAPTURED_PROCESS_BYTES) return combined
      return combined.slice(combined.length - MAX_CAPTURED_PROCESS_BYTES)
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk)
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk)
    })

    const exitDeferred = yield* Deferred.make<number | null>()
    const ctxServices = yield* Effect.context<never>()
    const runFork = Effect.runForkWith(ctxServices)

    child.once("error", (err) => {
      stderr = stderr ? `${stderr}\n${err.message}` : err.message
      runFork(Deferred.succeed(exitDeferred, 127))
    })
    child.once("close", (code) => {
      runFork(Deferred.succeed(exitDeferred, code))
    })

    const killWatcher = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(timeoutMs)).pipe(
        Effect.andThen(
          Effect.sync(() => {
            timedOut = true
            try {
              child.kill("SIGTERM")
            } catch {
              // ignore
            }
          })
        ),
        Effect.andThen(Effect.sleep(Duration.millis(1_500))),
        Effect.andThen(
          Effect.sync(() => {
            try {
              child.kill("SIGKILL")
            } catch {
              // ignore
            }
          })
        )
      )
    )

    const exitCode = yield* Deferred.await(exitDeferred).pipe(
      Effect.ensuring(Fiber.interrupt(killWatcher))
    )

    return {
      exitCode,
      timedOut,
      stdout,
      stderr,
      durationMs: Math.max(0, Date.now() - startedAt)
    }
  })

export const defaultCommandRunner: CommandRunner = (opts) =>
  spawnCaptured("/bin/sh", ["-c", opts.command], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs
  })

export const defaultGitRunner: GitRunner = (opts) =>
  spawnCaptured("git", opts.args, {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    env: buildChildProcessEnv({
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C"
    })
  })

// ---- Default live Stage B independent read-only verifier runner ----

export interface LiveStageBConfig {
  readonly apiKey?: string | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const resolveLiveVerifierApiKey = (
  explicit: string | undefined,
  envCfg: ReturnType<typeof loadGoalVerifierEnvConfig>
): string =>
  (
    explicit ??
    Option.getOrElse(Option.map(envCfg.apiKey, Redacted.value), () => "")
  ).trim()

export const makeLiveStageBRunner = (
  config?: LiveStageBConfig
): StageBVerifierRunner | undefined => {
  const envCfg = loadGoalVerifierEnvConfig()
  const apiKey = resolveLiveVerifierApiKey(config?.apiKey, envCfg)
  if (apiKey.length === 0) return undefined

  const model =
    (config?.model ?? Option.getOrElse(envCfg.model, () => "")).trim() || DEFAULT_VERIFIER_MODEL
  const baseUrl = (
    config?.baseUrl ??
    Option.getOrElse(envCfg.baseUrl, () => "https://generativelanguage.googleapis.com/v1beta")
  )
    .trim()
    .replace(/\/+$/, "")
  const timeoutMs = config?.timeoutMs ?? DEFAULT_VERIFIER_TIMEOUT_MS
  const fetchFn = config?.fetchImpl ?? serverFetchCompat

  return ({ freshInput }) =>
    Effect.tryPromise({
      try: async (signal): Promise<StageBVerifierRunnerOutput> => {
        const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`
        // Strictly read-only: ZERO tool declarations are provided to the verifier model,
        // and ONLY freshInput.systemPrompt + freshInput.userPrompt (zero worker CoT/history)
        // are transmitted.
        const res = await fetchFn(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": apiKey
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: freshInput.systemPrompt }]
            },
            contents: [
              {
                role: "user",
                parts: [{ text: freshInput.userPrompt }]
              }
            ],
            generationConfig: {
              temperature: 0,
              responseMimeType: "application/json"
            }
          }),
          signal
        })
        if (!res.ok) {
          const body = await res.text().catch(() => "")
          throw new Error(`Stage B verifier HTTP ${res.status}: ${body.slice(0, 240)}`)
        }
        const payload = (await res.json()) as {
          readonly candidates?: ReadonlyArray<{
            readonly content?: {
              readonly parts?: ReadonlyArray<{ readonly text?: string | undefined }> | undefined
            } | undefined
          }> | undefined
        }
        const text =
          payload.candidates?.[0]?.content?.parts
            ?.map((p) => p.text ?? "")
            .join("")
            .trim() ?? ""
        return {
          rawText: text,
          model,
          readOnlyEnforced: true
        }
      },
      catch: (err) =>
        err instanceof GoalVerifierRunnerError
          ? err
          : new GoalVerifierRunnerError(err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.flatMap((opt) =>
        Option.isSome(opt)
          ? Effect.succeed(opt.value)
          : Effect.fail(new GoalVerifierRunnerError(`Stage B verifier timed out after ${timeoutMs}ms`))
      )
    )
}

// ---- Stage A deterministic oracle implementations ----

const isCommitted2xxEntry = (entry: SideEffectLedgerEntry): boolean => {
  if (entry.state !== "committed" || !entry.receipt) return false
  if (entry.receipt.status !== "committed") return false
  const status = entry.receipt.httpStatus
  if (status !== undefined && (status < 200 || status >= 300)) return false
  return (
    (entry.receipt.externalId !== undefined && entry.receipt.externalId.trim().length > 0) ||
    (entry.receipt.commitSha !== undefined && entry.receipt.commitSha.trim().length > 0) ||
    (status !== undefined && status >= 200 && status < 300)
  )
}

const entryMatchesClaim = (
  entry: SideEffectLedgerEntry,
  claim: ExternalActionClaim
): boolean => {
  const haystack = [
    entry.target,
    entry.toolName,
    entry.summary ?? "",
    entry.receipt?.externalId ?? "",
    entry.receipt?.commitSha ?? ""
  ]
    .join(" ")
    .toLowerCase()

  switch (claim.category) {
    case "github_pr": {
      const isGithub =
        entry.target === "github" || /\b(?:github|pull_request|pull|pr)\b/i.test(haystack)
      if (!isGithub) return false
      if (claim.externalRef) {
        const refClean = claim.externalRef.toLowerCase()
        const extId = (entry.receipt?.externalId ?? "").toLowerCase()
        // If receipt carries a specific externalId with a PR number, verify it doesn't point to a different PR
        if (extId.length > 0 && /^\d+$/.test(refClean)) {
          const extNumMatch = extId.match(/(?:#|\/pull\/|^)(\d+)$/)
          if (extNumMatch && extNumMatch[1] !== refClean) {
            return false
          }
        }
      }
      return true
    }
    case "issue_tracker": {
      const isTracker =
        /\b(?:linear|jira|issue|ticket|sentry|github\.issue|comment)\b/i.test(haystack)
      if (!isTracker) return false
      if (claim.externalRef) {
        const refClean = claim.externalRef.toLowerCase()
        const extId = (entry.receipt?.externalId ?? "").toLowerCase()
        if (extId.length > 0 && extId.includes("#") && /^\d+$/.test(refClean)) {
          const m = extId.match(/#(\d+)/)
          if (m && m[1] !== refClean) return false
        }
      }
      return true
    }
    case "deploy":
      return /\b(?:deploy|release|publish|vercel|fly|cloud|npm)\b/i.test(haystack)
    case "webhook_or_mcp":
      return entry.target === "webhook" || entry.target === "mcp"
  }
}

const checkExpectedFileOracle = (
  workspaceRoot: string,
  filePath: string,
  index: number
): Effect.Effect<{
  readonly receipt: OracleCheckReceipt
  readonly failure?: string | undefined
}> =>
  Effect.promise(async () => {
    const receiptId = `stageA:file_exists:${index + 1}`
    const trimmed = filePath.trim()
    if (trimmed.length === 0 || /[\x00-\x1f\x7f]/.test(trimmed)) {
      const failure = `Expected file path "${filePath}" is invalid.`
      return {
        receipt: {
          receiptId,
          kind: "file_exists" as const,
          label: `File: ${filePath}`,
          passed: false,
          summary: failure,
          filePath: trimmed
        },
        failure
      }
    }

    const resolvedRoot = path.resolve(workspaceRoot)
    const resolvedTarget = path.resolve(resolvedRoot, trimmed)
    const isInsideRoot =
      resolvedTarget !== resolvedRoot &&
      resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
    if (!isInsideRoot) {
      const failure = `Expected file "${trimmed}" rejected: path traversal outside workspace root.`
      return {
        receipt: {
          receiptId,
          kind: "file_exists" as const,
          label: `File: ${trimmed}`,
          passed: false,
          summary: failure,
          filePath: trimmed
        },
        failure
      }
    }

    try {
      const realRoot = await fs.realpath(resolvedRoot).catch(() => resolvedRoot)
      const stat = await fs.stat(resolvedTarget)
      const realTarget = await fs.realpath(resolvedTarget).catch(() => resolvedTarget)
      const realInside =
        realTarget !== realRoot && realTarget.startsWith(`${realRoot}${path.sep}`)
      if (!realInside) {
        const failure = `Expected file "${trimmed}" rejected: symlink escapes workspace root.`
        return {
          receipt: {
            receiptId,
            kind: "file_exists" as const,
            label: `File: ${trimmed}`,
            passed: false,
            summary: failure,
            filePath: trimmed
          },
          failure
        }
      }
      if (!stat.isFile()) {
        const failure = `Expected file "${trimmed}" is not a regular file.`
        return {
          receipt: {
            receiptId,
            kind: "file_exists" as const,
            label: `File: ${trimmed}`,
            passed: false,
            summary: failure,
            filePath: trimmed
          },
          failure
        }
      }
      if (stat.size <= 0) {
        const failure = `Expected file "${trimmed}" is empty (0 bytes).`
        return {
          receipt: {
            receiptId,
            kind: "file_exists" as const,
            label: `File: ${trimmed}`,
            passed: false,
            summary: failure,
            filePath: trimmed,
            fileSizeBytes: 0
          },
          failure
        }
      }
      return {
        receipt: {
          receiptId,
          kind: "file_exists" as const,
          label: `File: ${trimmed}`,
          passed: true,
          summary: `Verified non-empty file (${stat.size} bytes).`,
          filePath: trimmed,
          fileSizeBytes: stat.size
        }
      }
    } catch {
      const failure = `Expected file "${trimmed}" does not exist.`
      return {
        receipt: {
          receiptId,
          kind: "file_exists" as const,
          label: `File: ${trimmed}`,
          passed: false,
          summary: failure,
          filePath: trimmed,
          fileSizeBytes: 0
        },
        failure
      }
    }
  })

const checkGitOracle = (
  gitRunner: GitRunner,
  opts: {
    readonly cwd: string
    readonly expectedBranch?: string | undefined
    readonly requirePushed: boolean
    readonly requireClean: boolean
  }
): Effect.Effect<{
  readonly receipt: OracleCheckReceipt
  readonly failures: ReadonlyArray<string>
}> =>
  Effect.gen(function*() {
    const receiptId = "stageA:git_state:1"
    const failures: Array<string> = []

    const branchRes = yield* gitRunner({
      args: ["rev-parse", "--abbrev-ref", "HEAD"],
      cwd: opts.cwd
    })
    if (branchRes.exitCode !== 0) {
      const msg = `Git verification failed: "${opts.cwd}" is not a valid git repository (${branchRes.stderr.trim() || `exit ${branchRes.exitCode}`}).`
      failures.push(msg)
      return {
        receipt: {
          receiptId,
          kind: "git_state" as const,
          label: "Git branch & push state",
          passed: false,
          summary: msg,
          pushed: false
        },
        failures
      }
    }
    const branch = branchRes.stdout.trim()

    const headRes = yield* gitRunner({
      args: ["rev-parse", "HEAD"],
      cwd: opts.cwd
    })
    const headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : ""
    if (headSha.length === 0) {
      failures.push("Git verification failed: repository has no commits at HEAD.")
    }

    if (opts.expectedBranch && branch !== opts.expectedBranch) {
      failures.push(
        `Git branch mismatch: expected "${opts.expectedBranch}", found "${branch}".`
      )
    }

    const statusRes = yield* gitRunner({
      args: ["status", "--porcelain"],
      cwd: opts.cwd
    })
    const dirtyFiles =
      statusRes.exitCode === 0
        ? statusRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trimEnd())
            .filter((l) => l.trim().length > 0)
        : []

    if (opts.requireClean && dirtyFiles.length > 0) {
      failures.push(
        `Git working tree has ${dirtyFiles.length} uncommitted/untracked file(s): ${dirtyFiles.slice(0, 8).join(", ")}.`
      )
    }

    let remoteSha: string | undefined
    let pushed: boolean | undefined

    if (opts.requirePushed) {
      let remoteRef = "@{u}"
      const upstreamRes = yield* gitRunner({
        args: ["rev-parse", "@{u}"],
        cwd: opts.cwd
      })
      if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim().length > 0) {
        remoteSha = upstreamRes.stdout.trim()
      } else {
        const targetBranch = opts.expectedBranch || branch
        remoteRef = `origin/${targetBranch}`
        const originRefRes = yield* gitRunner({
          args: ["rev-parse", remoteRef],
          cwd: opts.cwd
        })
        if (originRefRes.exitCode === 0 && originRefRes.stdout.trim().length > 0) {
          remoteSha = originRefRes.stdout.trim()
        }
      }

      if (!remoteSha) {
        pushed = false
        failures.push(
          `Git push verification failed: no upstream/remote tracking ref found for branch "${opts.expectedBranch || branch}".`
        )
      } else if (headSha.length > 0) {
        const ancRes = yield* gitRunner({
          args: ["merge-base", "--is-ancestor", "HEAD", remoteRef],
          cwd: opts.cwd
        })
        pushed = ancRes.exitCode === 0
        if (!pushed) {
          failures.push(
            `Git push verification failed: local HEAD ${headSha.slice(0, 12)} on branch "${branch}" is ahead of ${remoteRef} (${remoteSha.slice(0, 12)}) and NOT pushed.`
          )
        }
      } else {
        pushed = false
      }
    }

    const passed = failures.length === 0
    const summaryParts: Array<string> = [`branch=${branch}`]
    if (headSha) summaryParts.push(`HEAD=${headSha.slice(0, 12)}`)
    if (pushed !== undefined) summaryParts.push(pushed ? "pushed=yes" : "pushed=no")
    if (dirtyFiles.length > 0) summaryParts.push(`dirty=${dirtyFiles.length}`)

    return {
      receipt: {
        receiptId,
        kind: "git_state" as const,
        label: "Git branch & push state",
        passed,
        summary: passed ? `Verified ${summaryParts.join(", ")}.` : failures[0]!,
        branch,
        ...(headSha ? { headSha } : {}),
        ...(remoteSha ? { remoteSha } : {}),
        ...(pushed !== undefined ? { pushed } : {}),
        ...(dirtyFiles.length > 0 ? { dirtyFiles } : {})
      },
      failures
    }
  })

const captureGitDiffSummary = (
  gitRunner: GitRunner,
  cwd: string | undefined
): Effect.Effect<string> =>
  Effect.gen(function*() {
    if (!cwd || cwd.trim().length === 0) return ""
    const checkRepo = yield* gitRunner({
      args: ["rev-parse", "--is-inside-work-tree"],
      cwd
    })
    if (checkRepo.exitCode !== 0) return ""

    const [statusRes, unstagedRes, stagedRes] = yield* Effect.all([
      gitRunner({ args: ["status", "--short"], cwd }),
      gitRunner({ args: ["diff", "--stat", "--patch"], cwd }),
      gitRunner({ args: ["diff", "--cached", "--stat", "--patch"], cwd })
    ])

    const parts: Array<string> = []
    if (statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0) {
      parts.push(`### git status --short\n${statusRes.stdout.trim()}`)
    }
    if (stagedRes.exitCode === 0 && stagedRes.stdout.trim().length > 0) {
      parts.push(`### git diff --cached\n${stagedRes.stdout.trim()}`)
    }
    if (unstagedRes.exitCode === 0 && unstagedRes.stdout.trim().length > 0) {
      parts.push(`### git diff\n${unstagedRes.stdout.trim()}`)
    }

    // If working tree has no uncommitted diff, inspect the latest commit (or upstream..HEAD)
    // so Stage B always sees real code changes committed during the turn.
    if (parts.length === 0) {
      const upstreamDiff = yield* gitRunner({
        args: ["diff", "--stat", "--patch", "@{u}..HEAD"],
        cwd
      })
      if (upstreamDiff.exitCode === 0 && upstreamDiff.stdout.trim().length > 0) {
        parts.push(`### git diff @{u}..HEAD\n${upstreamDiff.stdout.trim()}`)
      } else {
        const headShow = yield* gitRunner({
          args: ["show", "--stat", "--patch", "--max-count=1", "HEAD"],
          cwd
        })
        if (headShow.exitCode === 0 && headShow.stdout.trim().length > 0) {
          parts.push(`### git show HEAD\n${headShow.stdout.trim()}`)
        }
      }
    }

    return redactSensitiveText(parts.join("\n\n"), 14_000)
  })

const checkActionReceiptsOracle = (opts: {
  readonly spec: GoalSpec
  readonly assistantReply: string
  readonly turnEvents: ReadonlyArray<unknown>
}): {
  readonly shouldRun: boolean
  readonly receipt?: OracleCheckReceipt | undefined
  readonly failures: ReadonlyArray<string>
} => {
  const claims = detectExternalActionClaims(opts.assistantReply)
  const ledger = reconcileSideEffects(opts.turnEvents)
  const shouldRun =
    opts.spec.requireActionReceipts === true ||
    claims.length > 0 ||
    ledger.unknownInFlight.length > 0

  if (!shouldRun) {
    return { shouldRun: false, failures: [] }
  }

  const validCommitted = ledger.committed.filter(isCommitted2xxEntry)
  const committedReceiptIds = validCommitted.map((e) => `side_effect:${e.idempotencyKey}`)
  const failures: Array<string> = []
  const missingClaims: Array<string> = []

  for (const inFlight of ledger.unknownInFlight) {
    failures.push(
      `External side effect "${inFlight.toolName}" (${inFlight.target}, key=${inFlight.idempotencyKey.slice(0, 12)}) is unknown_in_flight with no committed receipt.`
    )
  }

  for (const claim of claims) {
    const matched = validCommitted.some((entry) => entryMatchesClaim(entry, claim))
    if (!matched) {
      missingClaims.push(claim.rawMatch)
      const matchingFailed = ledger.failed.find((entry) => entryMatchesClaim(entry, claim))
      const matchingInFlight = ledger.unknownInFlight.find((entry) =>
        entryMatchesClaim(entry, claim)
      )
      if (matchingInFlight) {
        failures.push(
          `Claimed external action "${claim.rawMatch}" is unverified: matching side effect "${matchingInFlight.toolName}" is unknown_in_flight.`
        )
      } else if (matchingFailed) {
        failures.push(
          `Claimed external action "${claim.rawMatch}" failed: matching side effect "${matchingFailed.toolName}" has status=failed (${matchingFailed.receipt?.error ?? "error"}).`
        )
      } else {
        failures.push(
          `Claimed external action "${claim.rawMatch}" is unverified: no committed 2xx side_effect_receipt found in turnEvents.`
        )
      }
    }
  }

  if (opts.spec.requireActionReceipts === true) {
    if (claims.length === 0 && validCommitted.length === 0) {
      failures.push(
        "External ActionReceipts are required, but zero committed 2xx side_effect_receipt records exist in turnEvents."
      )
    }
    for (const failed of ledger.failed) {
      failures.push(
        `External side effect "${failed.toolName}" (${failed.target}) ended in failed state (${failed.receipt?.error ?? `http=${failed.receipt?.httpStatus ?? "unknown"}`}).`
      )
    }
  }

  const passed = failures.length === 0
  const receipt: OracleCheckReceipt = {
    receiptId: "stageA:action_receipts:1",
    kind: "action_receipts",
    label: "External ActionReceipts",
    passed,
    summary: passed
      ? `Verified ${validCommitted.length} committed 2xx external action receipt(s).`
      : failures[0]!,
    ...(missingClaims.length > 0 ? { missingClaims } : {}),
    ...(committedReceiptIds.length > 0 ? { committedReceiptIds } : {})
  }

  return {
    shouldRun: true,
    receipt,
    failures
  }
}

// ---- GoalVerifier Effect Service ----

export interface GoalVerifierDeps {
  readonly commandRunner?: CommandRunner | undefined
  readonly gitRunner?: GitRunner | undefined
  readonly stageBRunner?: StageBVerifierRunner | undefined
}

export class GoalVerifier extends Context.Service<GoalVerifier, GoalVerifierApi>()(
  "openagents/GoalVerifier"
) {
  static readonly make = (deps?: GoalVerifierDeps): GoalVerifierApi => {
    const commandRunner = deps?.commandRunner ?? defaultCommandRunner
    const gitRunner = deps?.gitRunner ?? defaultGitRunner
    const stageBRunner = deps?.stageBRunner

    const runStageA = (params: VerifyGoalParams): Effect.Effect<StageAResult> =>
      Effect.gen(function*() {
        const startedAt = Date.now()
        const checks: Array<OracleCheckReceipt> = []
        const failureChecklist: Array<string> = []
        const effectiveCwd = (params.cwd ?? params.spec.cwd ?? "").trim()

        // 1. Command oracle (`verifyCommand`)
        if (params.spec.verifyCommand && params.spec.verifyCommand.trim().length > 0) {
          const cmd = params.spec.verifyCommand.trim()
          if (effectiveCwd.length === 0) {
            const msg = `Verification command \`${cmd}\` cannot run: workspace directory is empty.`
            checks.push({
              receiptId: "stageA:verify_command:1",
              kind: "verify_command",
              label: "Verification command",
              passed: false,
              summary: msg,
              command: cmd,
              exitCode: null
            })
            failureChecklist.push(msg)
          } else {
            const timeoutMs = params.commandTimeoutMs ?? DEFAULT_VERIFY_COMMAND_TIMEOUT_MS
            const res = yield* commandRunner({ command: cmd, cwd: effectiveCwd, timeoutMs })
            const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n")
            const outputTail = combined.length > 0 ? redactSensitiveText(combined, 1600) : undefined
            const passed = !res.timedOut && res.exitCode === 0
            const oneLineTail = outputTail
              ? outputTail.split(/\r?\n/).slice(-3).join(" | ").slice(0, 220)
              : ""
            const failureMsg = res.timedOut
              ? `Verification command \`${cmd}\` timed out after ${timeoutMs}ms.`
              : `Verification command \`${cmd}\` failed with exit code ${res.exitCode ?? "null"}${oneLineTail ? `: ${oneLineTail}` : ""}.`

            checks.push({
              receiptId: "stageA:verify_command:1",
              kind: "verify_command",
              label: "Verification command",
              passed,
              summary: passed
                ? `Command \`${cmd}\` exited 0 in ${res.durationMs}ms.`
                : failureMsg,
              command: cmd,
              exitCode: res.exitCode,
              durationMs: res.durationMs,
              ...(outputTail !== undefined ? { outputTail } : {})
            })
            if (!passed) {
              failureChecklist.push(failureMsg)
            }
          }
        }

        // 2. Git / push oracle (`expectedBranch`, `requirePushed`, or commit/push claim in reply)
        const gitClaim = detectReplyCommitOrPushClaim(params.assistantReply)
        const shouldCheckGit =
          (params.spec.expectedBranch !== undefined &&
            params.spec.expectedBranch.trim().length > 0) ||
          params.spec.requirePushed === true ||
          gitClaim.claimedCommit ||
          gitClaim.claimedPush

        if (shouldCheckGit) {
          if (effectiveCwd.length === 0) {
            const msg = "Git verification failed: workspace directory is not configured."
            checks.push({
              receiptId: "stageA:git_state:1",
              kind: "git_state",
              label: "Git branch & push state",
              passed: false,
              summary: msg,
              pushed: false
            })
            failureChecklist.push(msg)
          } else {
            const gitOut = yield* checkGitOracle(gitRunner, {
              cwd: effectiveCwd,
              expectedBranch: params.spec.expectedBranch ?? gitClaim.claimedBranch,
              requirePushed: params.spec.requirePushed === true || gitClaim.claimedPush,
              requireClean:
                params.spec.requirePushed === true ||
                gitClaim.claimedCommit ||
                gitClaim.claimedPush
            })
            checks.push(gitOut.receipt)
            for (const f of gitOut.failures) failureChecklist.push(f)
          }
        }

        // 3. File existence & non-empty oracle (`expectedFiles`)
        const expectedFiles = params.spec.expectedFiles ?? []
        if (expectedFiles.length > 0) {
          if (effectiveCwd.length === 0) {
            const msg = "Expected file verification failed: workspace directory is not configured."
            checks.push({
              receiptId: "stageA:file_exists:1",
              kind: "file_exists",
              label: "Expected files",
              passed: false,
              summary: msg
            })
            failureChecklist.push(msg)
          } else {
            for (let i = 0; i < expectedFiles.length; i += 1) {
              const fileRes = yield* checkExpectedFileOracle(effectiveCwd, expectedFiles[i]!, i)
              checks.push(fileRes.receipt)
              if (fileRes.failure) failureChecklist.push(fileRes.failure)
            }
          }
        }

        // 4. External ActionReceipt oracle (`requireActionReceipts` + claim detector)
        const actionOut = checkActionReceiptsOracle({
          spec: params.spec,
          assistantReply: params.assistantReply,
          turnEvents: params.turnEvents
        })
        if (actionOut.shouldRun && actionOut.receipt) {
          checks.push(actionOut.receipt)
          for (const f of actionOut.failures) failureChecklist.push(f)
        }

        const checkedAt = params.nowMs ?? Date.now()
        return {
          passed: failureChecklist.length === 0,
          checks,
          failureChecklist,
          durationMs: Math.max(0, Date.now() - startedAt),
          checkedAt
        }
      })

    const verify = (params: VerifyGoalParams): Effect.Effect<GoalVerificationReport> =>
      Effect.gen(function*() {
        const maxIterations = clampMaxIterations(params.spec.maxIterations)
        const iteration = Math.max(1, Math.floor(params.iteration))
        const effectiveCwd = (params.cwd ?? params.spec.cwd ?? "").trim() || undefined

        // Stage A — Deterministic machine oracles (zero LLM trust)
        const stageA = yield* runStageA(params)

        // Short-circuit: if ANY Stage A oracle fails, DO NOT run Stage B and NEVER complete!
        if (!stageA.passed) {
          const exhausted = isGoalBudgetExhausted({
            spec: params.spec,
            iteration,
            turnsUsed: params.turnsUsed,
            spentUsd: params.spentUsd
          })
          const status: GoalStatus = exhausted ? "budget_limited" : "active"
          return {
            kind: GOAL_VERIFICATION_RECEIPT_KIND,
            goalId: params.spec.goalId,
            ...(params.turnId ? { turnId: params.turnId } : {}),
            iteration,
            maxIterations,
            status,
            objective: params.spec.objective,
            stageA,
            failureChecklist: [...stageA.failureChecklist],
            verifiedAt: params.nowMs ?? Date.now()
          }
        }

        // Determine if Stage B independent semantic verifier is required
        const hasAcceptanceCriteria = (params.spec.acceptanceCriteria?.length ?? 0) > 0
        const isAutonomousGoal =
          params.spec.source === "slash_goal" ||
          params.spec.source === "routine" ||
          params.spec.source === "project_thread" ||
          params.spec.source === "autonomous"
        const shouldRunStageB =
          params.requireStageB === true ||
          hasAcceptanceCriteria ||
          (params.requireStageB !== false && stageBRunner !== undefined && isAutonomousGoal)

        if (!shouldRunStageB) {
          return {
            kind: GOAL_VERIFICATION_RECEIPT_KIND,
            goalId: params.spec.goalId,
            ...(params.turnId ? { turnId: params.turnId } : {}),
            iteration,
            maxIterations,
            status: "complete",
            objective: params.spec.objective,
            stageA,
            failureChecklist: [],
            verifiedAt: params.nowMs ?? Date.now()
          }
        }

        // Stage B — Fresh-context independent read-only verifier
        const stageBStartedAt = Date.now()
        const stageBReceiptId = `stageB:verdict:${iteration}`

        if (stageBRunner === undefined) {
          // Fail-closed: open-ended acceptance criteria cannot be silently approved without a verifier.
          const reason =
            "Stage B independent verifier is unavailable (no verifier runner or API key configured; fail-closed)."
          const stageB: StageBResult = {
            receiptId: stageBReceiptId,
            verdict: "rejected",
            citedReceipts: [],
            validCitedReceipts: [],
            failureChecklist: [reason],
            summary: reason,
            readOnlyEnforced: true,
            failClosedReason: "verifier_unavailable",
            durationMs: Math.max(0, Date.now() - stageBStartedAt),
            verifiedAt: params.nowMs ?? Date.now()
          }
          const exhausted = isGoalBudgetExhausted({
            spec: params.spec,
            iteration,
            turnsUsed: params.turnsUsed,
            spentUsd: params.spentUsd
          })
          return {
            kind: GOAL_VERIFICATION_RECEIPT_KIND,
            goalId: params.spec.goalId,
            ...(params.turnId ? { turnId: params.turnId } : {}),
            iteration,
            maxIterations,
            status: exhausted ? "budget_limited" : "blocked",
            objective: params.spec.objective,
            stageA,
            stageB,
            failureChecklist: [...stageB.failureChecklist],
            verifiedAt: params.nowMs ?? Date.now()
          }
        }

        const gitDiffSummary = yield* captureGitDiffSummary(gitRunner, effectiveCwd)
        // STRUCTURAL ISOLATION: assistantReply is NEVER passed into buildFreshVerifierInput!
        const freshInput = buildFreshVerifierInput({
          spec: params.spec,
          iteration,
          stageA,
          gitDiffSummary,
          turnEvents: params.turnEvents,
          turnId: params.turnId
        })

        const runnerResult = yield* stageBRunner({
          freshInput,
          readOnly: true,
          ...(effectiveCwd !== undefined ? { cwd: effectiveCwd } : {})
        }).pipe(Effect.result)

        let stageB: StageBResult
        if (runnerResult._tag === "Failure") {
          const errMsg = `Stage B verifier execution error (fail-closed): ${runnerResult.failure.message}`
          stageB = {
            receiptId: stageBReceiptId,
            verdict: "rejected",
            citedReceipts: [],
            validCitedReceipts: [],
            failureChecklist: [errMsg],
            summary: errMsg,
            readOnlyEnforced: true,
            failClosedReason: "verifier_error",
            durationMs: Math.max(0, Date.now() - stageBStartedAt),
            verifiedAt: params.nowMs ?? Date.now()
          }
        } else {
          stageB = parseStageBVerdictResponse({
            rawText: runnerResult.success.rawText,
            validReceiptIds: freshInput.validReceiptIds,
            receiptId: stageBReceiptId,
            readOnlyEnforced: runnerResult.success.readOnlyEnforced,
            verifierModel: runnerResult.success.model,
            durationMs: Date.now() - stageBStartedAt,
            verifiedAt: params.nowMs ?? Date.now()
          })
        }

        if (stageB.verdict === "approved") {
          return {
            kind: GOAL_VERIFICATION_RECEIPT_KIND,
            goalId: params.spec.goalId,
            ...(params.turnId ? { turnId: params.turnId } : {}),
            iteration,
            maxIterations,
            status: "complete",
            objective: params.spec.objective,
            stageA,
            stageB,
            failureChecklist: [],
            verifiedAt: params.nowMs ?? Date.now()
          }
        }

        const exhausted = isGoalBudgetExhausted({
          spec: params.spec,
          iteration,
          turnsUsed: params.turnsUsed,
          spentUsd: params.spentUsd
        })
        return {
          kind: GOAL_VERIFICATION_RECEIPT_KIND,
          goalId: params.spec.goalId,
          ...(params.turnId ? { turnId: params.turnId } : {}),
          iteration,
          maxIterations,
          status: exhausted ? "budget_limited" : "active",
          objective: params.spec.objective,
          stageA,
          stageB,
          failureChecklist: [...stageB.failureChecklist],
          verifiedAt: params.nowMs ?? Date.now()
        }
      })

    return GoalVerifier.of({
      runStageA,
      verify
    })
  }

  static readonly makeFromEnv = (config?: LiveStageBConfig): GoalVerifierApi =>
    GoalVerifier.make({
      stageBRunner: makeLiveStageBRunner(config)
    })

  static readonly layer = (deps?: GoalVerifierDeps): Layer.Layer<GoalVerifier> =>
    Layer.succeed(GoalVerifier, GoalVerifier.make(deps))

  static readonly layerFromEnv: Layer.Layer<GoalVerifier> = Layer.sync(GoalVerifier, () =>
    GoalVerifier.makeFromEnv()
  )
}
