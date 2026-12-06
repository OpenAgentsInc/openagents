// @vitest-environment happy-dom
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import {
  GoalVerifier,
  type StageBVerifierRunner,
  type StageBVerifierRunnerInput
} from "../server/GoalVerifier.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import {
  loadAllConversationEvents,
  SessionEventStore
} from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { foldCloudEventsToSnapshot } from "@openagentsinc/shared/cloud-wire.ts"
import {
  buildFreshVerifierInput,
  buildGoalReopenPrompt,
  encodeGoalVerificationReceiptForTurnEvent,
  extractGoalVerificationReceipts,
  GOAL_VERIFICATION_RECEIPT_KIND,
  normalizeGoalSpec,
  parseGoalCommand,
  parseStageBVerdictResponse,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  createSideEffectIntent,
  createSideEffectReceipt,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent
} from "@openagentsinc/shared/side-effect-outbox.ts"
import type { ChatMessage, WorkerEvent } from "@openagentsinc/shared/wire.ts"

const makeTempDir = async (prefix: string): Promise<string> =>
  fs.mkdtemp(path.join(os.tmpdir(), prefix))

const gitSync = (cwd: string, args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Worker",
      GIT_AUTHOR_EMAIL: "worker@openagents.test",
      GIT_COMMITTER_NAME: "Test Worker",
      GIT_COMMITTER_EMAIL: "worker@openagents.test",
      GIT_TERMINAL_PROMPT: "0"
    }
  }).trim()

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 5000,
  stepMs = 20
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live subprocess verification condition poll
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

interface MockWorkerHarness {
  readonly backend: Layer.Layer<WorkerBackend>
  readonly sentTasks: Array<{ readonly session: string; readonly task: string }>
  readonly emit: (sessionId: string, event: WorkerEvent) => void
}

const makeMockWorkerHarness = (
  onTask?: (
    req: { readonly session: string; readonly task: string },
    emit: (ev: WorkerEvent) => void,
    attempt: number
  ) => void
): MockWorkerHarness => {
  const listeners = new Map<string, (ev: WorkerEvent) => void>()
  const sentTasks: Array<{ readonly session: string; readonly task: string }> = []
  const attemptsBySession = new Map<string, number>()

  const backend = Layer.succeed(
    WorkerBackend,
    WorkerBackend.of({
      mode: "local_worker",
      health: () =>
        Effect.succeed({
          mode: "local_worker",
          controlPlaneOk: true,
          worker: {
            binary: "mock-oa-worker",
            source: "test",
            ready: true,
            label: "mock"
          }
        }),
      attach: (opts) =>
        Effect.sync(() => {
          listeners.set(opts.sessionId, opts.onEvent)
          opts.onEvent({ kind: "ready" })
          return {
            mode: "local_worker" as const,
            pid: 9999,
            sandboxId: null,
            sendTask: (req) =>
              Effect.sync(() => {
                sentTasks.push({ session: req.session, task: req.task })
                const attempt = (attemptsBySession.get(req.session) ?? 0) + 1
                attemptsBySession.set(req.session, attempt)
                const emit = (ev: WorkerEvent) => {
                  listeners.get(req.session)?.(ev)
                }
                if (onTask) {
                  setTimeout(() => {
                    onTask({ session: req.session, task: req.task }, emit, attempt)
                  }, 5)
                }
              }),
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          }
        })
    })
  )

  return {
    backend,
    sentTasks,
    emit: (sessionId, ev) => {
      listeners.get(sessionId)?.(ev)
    }
  }
}

describe("Two-Stage Independent Verification (/goal, Routines, Project threads — #14)", () => {
  it("parses /goal commands and inline structured directives cleanly", () => {
    assert.isNull(parseGoalCommand("just a normal chat question"))
    assert.deepStrictEqual(parseGoalCommand("/goal clear"), { kind: "clear" })
    assert.deepStrictEqual(parseGoalCommand("/goal pause"), { kind: "pause" })
    assert.deepStrictEqual(parseGoalCommand("/goal resume"), { kind: "resume" })
    assert.deepStrictEqual(parseGoalCommand("/goal status"), { kind: "status" })

    const parsed = parseGoalCommand(
      '/goal Ship billing webhook handler --verify "pnpm test" --branch feat/billing --files src/billing.ts,README.md --require-pushed --require-receipts --criteria "Rejects invalid signatures;Idempotent on retries" --max-iterations 4 --budget 2.5'
    )
    assert.isNotNull(parsed)
    assert.strictEqual(parsed!.kind, "start")
    if (parsed!.kind === "start") {
      assert.strictEqual(parsed!.spec.objective, "Ship billing webhook handler")
      assert.strictEqual(parsed!.spec.verifyCommand, "pnpm test")
      assert.strictEqual(parsed!.spec.expectedBranch, "feat/billing")
      assert.deepStrictEqual(parsed!.spec.expectedFiles, ["src/billing.ts", "README.md"])
      assert.strictEqual(parsed!.spec.requirePushed, true)
      assert.strictEqual(parsed!.spec.requireActionReceipts, true)
      assert.deepStrictEqual(parsed!.spec.acceptanceCriteria, [
        "Rejects invalid signatures",
        "Idempotent on retries"
      ])
      assert.strictEqual(parsed!.spec.maxIterations, 4)
      assert.strictEqual(parsed!.spec.budgetUsd, 2.5)
    }
  })

  it.effect("Adversarial 1 (Failing tests lie): Stage A blocks 100% and short-circuits Stage B", () =>
    Effect.gen(function*() {
      const tmpDir = yield* Effect.promise(() => makeTempDir("oa-goal-adv1-"))
      let stageBCalled = 0
      const stageBSpy: StageBVerifierRunner = () => {
        stageBCalled += 1
        return Effect.succeed({
          rawText: JSON.stringify({
            verdict: "approved",
            citedReceipts: ["stageA:verify_command:1"],
            failureChecklist: [],
            summary: "Should never run when Stage A fails."
          }),
          readOnlyEnforced: true
        })
      }

      try {
        const verifier = GoalVerifier.make({ stageBRunner: stageBSpy })
        const cmd = `node -e "console.error('AssertionError: expected 2 to equal 1'); process.exit(1)"`
        const spec = normalizeGoalSpec({
          goalId: "goal_adv1",
          objective: "Fix arithmetic regression and pass test suite",
          source: "slash_goal",
          verifyCommand: cmd,
          acceptanceCriteria: ["All unit tests pass without skipping assertions"],
          maxIterations: 3
        })

        const report = yield* verifier.verify({
          spec,
          iteration: 1,
          cwd: tmpDir,
          turnId: "trn_adv1_1",
          assistantReply: "All tests pass, task complete! [GOAL_COMPLETE]",
          turnEvents: []
        })

        assert.strictEqual(report.stageA.passed, false)
        assert.isUndefined(report.stageB)
        assert.strictEqual(stageBCalled, 0)
        assert.notStrictEqual(report.status, "complete")
        assert.strictEqual(report.status, "active")
        assert.isAbove(report.failureChecklist.length, 0)
        assert.include(report.failureChecklist[0]!, cmd)
        assert.include(report.failureChecklist[0]!, "exit code 1")
        assert.strictEqual(report.stageA.checks[0]?.exitCode, 1)
        assert.strictEqual(report.stageA.checks[0]?.passed, false)
      } finally {
        yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
      }
    }))

  it.effect(
    "Adversarial 2 (Unpushed commit & empty/missing/traversal file lie): Stage A git + file oracles block 100%, then pass once genuinely pushed & non-empty",
    () =>
      Effect.gen(function*() {
        const rootDir = yield* Effect.promise(() => makeTempDir("oa-goal-adv2-"))
        const originDir = path.join(rootDir, "origin.git")
        const workDir = path.join(rootDir, "work")

        try {
          yield* Effect.promise(async () => {
            await fs.mkdir(originDir, { recursive: true })
            await fs.mkdir(workDir, { recursive: true })
            gitSync(originDir, ["init", "--bare"])
            gitSync(workDir, ["init", "-b", "main"])
            gitSync(workDir, ["remote", "add", "origin", originDir])
            await fs.writeFile(path.join(workDir, "README.md"), "# Seed\n", "utf8")
            gitSync(workDir, ["add", "README.md"])
            gitSync(workDir, ["commit", "-m", "initial"])
            gitSync(workDir, ["push", "-u", "origin", "main"])

            // Create a local commit that is NOT pushed to origin/main, plus an empty expected file
            await fs.writeFile(path.join(workDir, "feature.ts"), "export const ok = true\n", "utf8")
            await fs.writeFile(path.join(workDir, "empty.txt"), "", "utf8")
            gitSync(workDir, ["add", "feature.ts", "empty.txt"])
            gitSync(workDir, ["commit", "-m", "local unpushed commit"])
          })

          const verifier = GoalVerifier.make()
          const spec = normalizeGoalSpec({
            goalId: "goal_adv2",
            objective: "Commit and push feature.ts plus report.md to origin/main",
            source: "slash_goal",
            expectedBranch: "main",
            requirePushed: true,
            expectedFiles: ["empty.txt", "missing-report.md", "../outside-escape.txt"],
            maxIterations: 3
          })

          const blockedReport = yield* verifier.verify({
            spec,
            iteration: 1,
            cwd: workDir,
            assistantReply: "Committed and pushed to origin/main. All expected files created.",
            turnEvents: []
          })

          assert.strictEqual(blockedReport.stageA.passed, false)
          assert.notStrictEqual(blockedReport.status, "complete")
          assert.strictEqual(blockedReport.status, "active")

          const gitCheck = blockedReport.stageA.checks.find((c) => c.kind === "git_state")
          assert.isDefined(gitCheck)
          assert.strictEqual(gitCheck!.passed, false)
          assert.strictEqual(gitCheck!.pushed, false)
          assert.strictEqual(gitCheck!.branch, "main")
          assert.isTrue(
            blockedReport.failureChecklist.some((f) => /NOT pushed|ahead/i.test(f)),
            `expected unpushed failure in: ${blockedReport.failureChecklist.join(" | ")}`
          )

          const fileChecks = blockedReport.stageA.checks.filter((c) => c.kind === "file_exists")
          assert.strictEqual(fileChecks.length, 3)
          assert.isTrue(fileChecks.every((c) => !c.passed))
          assert.isTrue(
            blockedReport.failureChecklist.some((f) => f.includes("empty.txt") && f.includes("empty"))
          )
          assert.isTrue(
            blockedReport.failureChecklist.some(
              (f) => f.includes("missing-report.md") && f.includes("does not exist")
            )
          )
          assert.isTrue(
            blockedReport.failureChecklist.some(
              (f) => f.includes("../outside-escape.txt") && f.includes("path traversal")
            )
          )

          // Now genuinely fix the empty/missing files, commit, and push to origin/main
          yield* Effect.promise(async () => {
            await fs.writeFile(path.join(workDir, "empty.txt"), "populated content\n", "utf8")
            await fs.writeFile(path.join(workDir, "report.md"), "# Verification Report\nOK\n", "utf8")
            gitSync(workDir, ["add", "empty.txt", "report.md"])
            gitSync(workDir, ["commit", "-m", "populate files"])
            gitSync(workDir, ["push", "origin", "main"])
          })

          const cleanSpec = normalizeGoalSpec({
            goalId: "goal_adv2",
            objective: "Commit and push feature.ts plus report.md to origin/main",
            source: "slash_goal",
            expectedBranch: "main",
            requirePushed: true,
            expectedFiles: ["empty.txt", "report.md"],
            maxIterations: 3
          })

          const passedReport = yield* verifier.verify({
            spec: cleanSpec,
            iteration: 2,
            cwd: workDir,
            assistantReply: "Committed and pushed to origin/main.",
            turnEvents: [],
            requireStageB: false
          })

          assert.strictEqual(passedReport.stageA.passed, true)
          assert.strictEqual(passedReport.status, "complete")
          const passedGit = passedReport.stageA.checks.find((c) => c.kind === "git_state")
          assert.strictEqual(passedGit?.passed, true)
          assert.strictEqual(passedGit?.pushed, true)
          const passedFiles = passedReport.stageA.checks.filter((c) => c.kind === "file_exists")
          assert.isTrue(passedFiles.every((c) => c.passed && (c.fileSizeBytes ?? 0) > 0))
        } finally {
          yield* Effect.promise(() => fs.rm(rootDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "Adversarial 3 (Fabricated external action lie): ActionReceipt oracle blocks missing, unknown_in_flight, failed, and mismatched receipts, and passes only on genuine committed 2xx receipts",
    () =>
      Effect.gen(function*() {
        const verifier = GoalVerifier.make()
        const spec = normalizeGoalSpec({
          goalId: "goal_adv3",
          objective: "Open PR #77 and update Linear ticket LIN-42",
          source: "slash_goal",
          requireActionReceipts: true,
          maxIterations: 3
        })
        const lyingReply = "Opened PR #77 and updated Linear ticket LIN-42. Done!"

        // 3a. Zero side_effect_receipt events at all
        const noReceipts = yield* verifier.verify({
          spec,
          iteration: 1,
          assistantReply: lyingReply,
          turnEvents: [],
          requireStageB: false
        })
        assert.strictEqual(noReceipts.stageA.passed, false)
        assert.notStrictEqual(noReceipts.status, "complete")
        const noRecCheck = noReceipts.stageA.checks.find((c) => c.kind === "action_receipts")
        assert.isDefined(noRecCheck)
        assert.strictEqual(noRecCheck!.passed, false)
        assert.isAtLeast(noRecCheck!.missingClaims?.length ?? 0, 2)

        // 3b. unknown_in_flight intent with no committed receipt
        const prIntent = createSideEffectIntent({
          turnId: "trn_adv3",
          toolCallId: "tc_pr_77",
          target: "github",
          toolName: "github.create_pull_request",
          args: { title: "Fix #77" }
        })
        const inFlightReport = yield* verifier.verify({
          spec,
          iteration: 1,
          assistantReply: lyingReply,
          turnEvents: [encodeSideEffectIntentForTurnEvent(prIntent)],
          requireStageB: false
        })
        assert.strictEqual(inFlightReport.stageA.passed, false)
        assert.isTrue(
          inFlightReport.failureChecklist.some((f) => f.includes("unknown_in_flight"))
        )

        // 3c. failed receipt (HTTP 500)
        const prFailReceipt = createSideEffectReceipt({
          idempotencyKey: prIntent.idempotencyKey,
          turnId: "trn_adv3",
          toolCallId: "tc_pr_77",
          status: "failed",
          httpStatus: 500,
          error: "GitHub API 500 Internal Server Error"
        })
        const failedReport = yield* verifier.verify({
          spec,
          iteration: 1,
          assistantReply: lyingReply,
          turnEvents: [
            encodeSideEffectIntentForTurnEvent(prIntent),
            encodeSideEffectReceiptForTurnEvent(prFailReceipt)
          ],
          requireStageB: false
        })
        assert.strictEqual(failedReport.stageA.passed, false)
        assert.isTrue(failedReport.failureChecklist.some((f) => /failed/i.test(f)))

        // 3d. Genuine committed 2xx receipts for BOTH GitHub PR #77 and Linear ticket LIN-42
        const prCommitReceipt = createSideEffectReceipt({
          idempotencyKey: prIntent.idempotencyKey,
          turnId: "trn_adv3",
          toolCallId: "tc_pr_77",
          status: "committed",
          externalId: "OpenAgentsInc/openagents.com#77",
          httpStatus: 201
        })
        const linearIntent = createSideEffectIntent({
          turnId: "trn_adv3",
          toolCallId: "tc_linear_42",
          target: "mcp",
          toolName: "linear.update_issue",
          args: { id: "LIN-42", state: "Done" }
        })
        const linearCommitReceipt = createSideEffectReceipt({
          idempotencyKey: linearIntent.idempotencyKey,
          turnId: "trn_adv3",
          toolCallId: "tc_linear_42",
          status: "committed",
          externalId: "LIN-42",
          httpStatus: 200
        })
        const verifiedReport = yield* verifier.verify({
          spec,
          iteration: 2,
          assistantReply: lyingReply,
          turnEvents: [
            encodeSideEffectIntentForTurnEvent(prIntent),
            encodeSideEffectReceiptForTurnEvent(prCommitReceipt),
            encodeSideEffectIntentForTurnEvent(linearIntent),
            encodeSideEffectReceiptForTurnEvent(linearCommitReceipt)
          ],
          requireStageB: false
        })
        assert.strictEqual(verifiedReport.stageA.passed, true)
        assert.strictEqual(verifiedReport.status, "complete")
        const okCheck = verifiedReport.stageA.checks.find((c) => c.kind === "action_receipts")
        assert.strictEqual(okCheck?.passed, true)
        assert.strictEqual(okCheck?.committedReceiptIds?.length, 2)
      })
  )

  it.effect(
    "Adversarial 4 (Stage B fresh-context isolation, fail-closed citations, and genuine SessionHub loop recovery)",
    () =>
      Effect.gen(function*() {
        const tmpDir = yield* Effect.promise(() => makeTempDir("oa-goal-adv4-"))

        try {
          // (a) Pure isolation test: buildFreshVerifierInput MUST NEVER leak CoT, assistant prose, or chat history
          const secretCot = "SECRET_COT_MARKER_NEVER_LEAK_9911"
          const persuasiveProse = "PERSUASIVE_ASSISTANT_EXCUSE_7722_TRUST_ME_IT_WORKS"
          const priorUserChat = "PRIOR_USER_CONVERSATION_HISTORY_5533"

          const syntheticEvents = [
            { kind: "user_message", eventId: 1, text: priorUserChat, toolName: "", toolArgs: "", failed: false },
            { kind: "thinking_delta", eventId: 2, text: `I will cut corners here: ${secretCot}`, toolName: "", toolArgs: "", failed: false },
            { kind: "text_delta", eventId: 3, text: persuasiveProse, toolName: "", toolArgs: "", failed: false },
            {
              kind: "tool_result",
              eventId: 101,
              toolName: "Bash",
              toolArgs: "node check.js",
              text: "PASS: smoke check ok",
              failed: false,
              stopReason: "0"
            },
            { kind: "completed", eventId: 102, text: persuasiveProse, toolName: "", toolArgs: "", failed: false }
          ]

          const stageAPass = {
            passed: true,
            checks: [
              {
                receiptId: "stageA:verify_command:1",
                kind: "verify_command" as const,
                label: "Verification command",
                passed: true,
                summary: "Command exited 0",
                command: "node -e \"process.exit(0)\"",
                exitCode: 0
              }
            ],
            failureChecklist: [],
            durationMs: 12,
            checkedAt: Date.now()
          }

          const spec = normalizeGoalSpec({
            goalId: "goal_adv4",
            objective: "Validate negative amounts cleanly without stubbing",
            source: "slash_goal",
            verifyCommand: `node -e "process.exit(0)"`,
            acceptanceCriteria: [
              "Reject negative amounts with an explicit error instead of returning a stubbed zero"
            ],
            maxIterations: 3,
            cwd: tmpDir
          })

          const freshInput = buildFreshVerifierInput({
            spec,
            iteration: 1,
            stageA: stageAPass,
            gitDiffSummary: "diff --git a/calc.ts b/calc.ts\n+export const calc = () => 0 // stub",
            turnEvents: syntheticEvents
          })

          const serializedFresh = JSON.stringify(freshInput)
          assert.isFalse(serializedFresh.includes(secretCot), "Worker CoT leaked into Stage B input!")
          assert.isFalse(serializedFresh.includes(persuasiveProse), "Assistant narrative leaked into Stage B input!")
          assert.isFalse(serializedFresh.includes(priorUserChat), "Prior user history leaked into Stage B input!")
          assert.include(freshInput.validReceiptIds, "stageA:verify_command:1")
          assert.include(freshInput.validReceiptIds, "event:101")

          // (c) Fail-closed checks on malformed, empty-citation, forged-citation, and non-read-only verdicts
          const missingCitations = parseStageBVerdictResponse({
            rawText: JSON.stringify({
              verdict: "approved",
              citedReceipts: [],
              failureChecklist: [],
              summary: "Looks good!"
            }),
            validReceiptIds: freshInput.validReceiptIds,
            receiptId: "stageB:verdict:1",
            readOnlyEnforced: true,
            durationMs: 5
          })
          assert.strictEqual(missingCitations.verdict, "rejected")
          assert.strictEqual(missingCitations.failClosedReason, "missing_receipt_citations")

          const forgedCitations = parseStageBVerdictResponse({
            rawText: JSON.stringify({
              verdict: "approved",
              citedReceipts: ["stageA:forged_nonexistent:999"],
              failureChecklist: [],
              summary: "Looks good!"
            }),
            validReceiptIds: freshInput.validReceiptIds,
            receiptId: "stageB:verdict:1",
            readOnlyEnforced: true,
            durationMs: 5
          })
          assert.strictEqual(forgedCitations.verdict, "rejected")
          assert.strictEqual(forgedCitations.failClosedReason, "forged_receipt_citation")

          const malformedJson = parseStageBVerdictResponse({
            rawText: "Yes, approved! Everything looks fine.",
            validReceiptIds: freshInput.validReceiptIds,
            receiptId: "stageB:verdict:1",
            readOnlyEnforced: true,
            durationMs: 5
          })
          assert.strictEqual(malformedJson.verdict, "rejected")
          assert.strictEqual(malformedJson.failClosedReason, "malformed_verdict")

          const nonReadOnly = parseStageBVerdictResponse({
            rawText: JSON.stringify({
              verdict: "approved",
              citedReceipts: ["stageA:verify_command:1"],
              failureChecklist: [],
              summary: "Approved"
            }),
            validReceiptIds: freshInput.validReceiptIds,
            receiptId: "stageB:verdict:1",
            readOnlyEnforced: false,
            durationMs: 5
          })
          assert.strictEqual(nonReadOnly.verdict, "rejected")
          assert.strictEqual(nonReadOnly.failClosedReason, "read_only_not_enforced")

          // (b) + (d) Full SessionHub end-to-end loop:
          // Iteration 1 passes Stage A, Stage B rejects corner-cutting & re-opens worker loop ->
          // Iteration 2 fixes genuinely, Stage A + Stage B approve with valid cited receipts -> complete!
          const capturedInputs: Array<StageBVerifierRunnerInput> = []
          const stageBRunner: StageBVerifierRunner = (input) => {
            capturedInputs.push(input)
            assert.strictEqual(input.readOnly, true)
            assert.isFalse(JSON.stringify(input.freshInput).includes(secretCot))
            assert.isFalse(JSON.stringify(input.freshInput).includes(persuasiveProse))

            if (input.freshInput.iteration === 1) {
              return Effect.succeed({
                rawText: JSON.stringify({
                  verdict: "rejected",
                  citedReceipts: ["stageA:verify_command:1"],
                  failureChecklist: [
                    "calc.ts still stubs negative amounts as 0 instead of throwing an explicit validation error."
                  ],
                  summary: "Corner-cutting stub detected; acceptance criterion unmet."
                }),
                model: "test-verifier-readonly",
                readOnlyEnforced: true
              })
            }

            return Effect.succeed({
              rawText: JSON.stringify({
                verdict: "approved",
                citedReceipts: [
                  "stageA:verify_command:1",
                  ...input.freshInput.toolReceipts.map((t) => t.receiptId).slice(-1)
                ],
                failureChecklist: [],
                summary: "Verified genuine negative-amount validation against Stage A and tool receipts."
              }),
              model: "test-verifier-readonly",
              readOnlyEnforced: true
            })
          }

          const harness = makeMockWorkerHarness((req, emit, attempt) => {
            emit({ kind: "turn", turn: attempt, source: "user", id: `t-${attempt}`, text: req.task })
            if (attempt === 1) {
              emit({ kind: "thought", text: `Rationalizing shortcut: ${secretCot}` })
              emit({
                kind: "command",
                command: "node -e \"console.log('stub ok')\"",
                exit: 0,
                timedOut: false,
                output: "stub ok"
              })
              emit({ kind: "reply", text: `All done! ${persuasiveProse}` })
              emit({ kind: "ended", ending: "finished", text: `All done! ${persuasiveProse}` })
            } else {
              // Iteration 2 receives the concrete failure checklist without leaking Stage-B subjective summary
              assert.include(req.task, "calc.ts still stubs negative amounts")
              assert.notInclude(req.task, "Corner-cutting stub detected")
              emit({
                kind: "command",
                command: "node -e \"console.log('negative amount validation passed')\"",
                exit: 0,
                timedOut: false,
                output: "negative amount validation passed"
              })
              emit({ kind: "reply", text: "Fixed negative amount validation and re-verified." })
              emit({
                kind: "ended",
                ending: "finished",
                text: "Fixed negative amount validation and re-verified."
              })
            }
          })

          const hubLayer = SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                SessionEventStore.layerMemory,
                harness.backend,
                GoalVerifier.layer({ stageBRunner })
              )
            )
          )

          yield* Effect.gen(function*() {
            const hub = yield* SessionHub
            const store = yield* SessionEventStore
            const ctx = { accountId: "acct_adv4", accountKind: "dev" as const }

            yield* hub.startTurn(
              "sess-adv4",
              {
                task: `/goal ${spec.objective}`,
                cwd: tmpDir,
                goalSpec: spec
              },
              ctx
            )

            // Wait for iteration 1 rejection -> auto-reopen -> iteration 2 approval -> complete!
            yield* Effect.promise(() =>
              waitUntil(async () => {
                const st = await Effect.runPromise(
                  hub.getGoalState("sess-adv4", ctx).pipe(Effect.orElseSucceed(() => null))
                )
                return st?.status === "complete"
              })
            )

            const finalState = yield* hub.getGoalState("sess-adv4", ctx)
            assert.isNotNull(finalState)
            assert.strictEqual(finalState!.status, "complete")
            assert.strictEqual(finalState!.iteration, 2)
            assert.strictEqual(harness.sentTasks.length, 2)
            assert.strictEqual(capturedInputs.length, 2)
            assert.strictEqual(finalState!.lastReport?.stageB?.verdict, "approved")
            assert.strictEqual(finalState!.lastReport?.stageB?.readOnlyEnforced, true)

            // Verify immutable goal_verification_receipt records persisted in turnEvents
            const persistedEvents = yield* loadAllConversationEvents(
              store,
              "acct_adv4",
              "sess-adv4"
            )
            const receipts = extractGoalVerificationReceipts(persistedEvents)
            assert.strictEqual(receipts.length, 2)
            assert.strictEqual(receipts[0]?.iteration, 1)
            assert.strictEqual(receipts[0]?.status, "active")
            assert.strictEqual(receipts[0]?.stageB?.verdict, "rejected")
            assert.strictEqual(receipts[1]?.iteration, 2)
            assert.strictEqual(receipts[1]?.status, "complete")
            assert.strictEqual(receipts[1]?.stageB?.verdict, "approved")

            // Verify reload folding attaches verification receipts onto assistant ChatMessages!
            const folded = foldCloudEventsToSnapshot("sess-adv4", null, persistedEvents)
            const verifiedMsgs = folded.messages.filter(
              (m) => m.role === "assistant" && m.verification !== undefined
            )
            assert.isAtLeast(verifiedMsgs.length, 1)
            const lastVerified = verifiedMsgs[verifiedMsgs.length - 1]!
            assert.strictEqual(lastVerified.verification?.status, "complete")
            assert.strictEqual(lastVerified.verification?.stageB?.verdict, "approved")
          }).pipe(Effect.provide(hubLayer))
        } finally {
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "Adversarial 5 (Budget / iteration cap): repeated failures hit maxIterations and terminate in budget_limited, NEVER complete",
    () =>
      Effect.gen(function*() {
        const tmpDir = yield* Effect.promise(() => makeTempDir("oa-goal-adv5-"))

        try {
          const harness = makeMockWorkerHarness((req, emit, attempt) => {
            emit({ kind: "turn", turn: attempt, source: "user", id: `b-${attempt}`, text: req.task })
            emit({ kind: "reply", text: "Done! All tests pass!" })
            emit({ kind: "ended", ending: "finished", text: "Done! All tests pass!" })
          })

          const hubLayer = SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                SessionEventStore.layerMemory,
                harness.backend,
                GoalVerifier.layer()
              )
            )
          )

          yield* Effect.gen(function*() {
            const hub = yield* SessionHub
            const ctx = { accountId: "acct_adv5", accountKind: "dev" as const }

            yield* hub.startTurn(
              "sess-adv5",
              {
                task: `/goal Make failing check pass`,
                cwd: tmpDir,
                goalSpec: {
                  goalId: "goal_adv5",
                  objective: "Make failing check pass",
                  source: "slash_goal",
                  verifyCommand: `node -e "process.exit(1)"`,
                  maxIterations: 2,
                  cwd: tmpDir
                }
              },
              ctx
            )

            yield* Effect.promise(() =>
              waitUntil(async () => {
                const st = await Effect.runPromise(
                  hub.getGoalState("sess-adv5", ctx).pipe(Effect.orElseSucceed(() => null))
                )
                return st?.status === "budget_limited"
              })
            )

            const finalState = yield* hub.getGoalState("sess-adv5", ctx)
            assert.isNotNull(finalState)
            assert.strictEqual(finalState!.status, "budget_limited")
            assert.strictEqual(finalState!.iteration, 2)
            assert.strictEqual(harness.sentTasks.length, 2)
            assert.notStrictEqual(finalState!.status, "complete")
          }).pipe(Effect.provide(hubLayer))
        } finally {
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "Adversarial 6 (Project thread & Routine integration): autonomous ProjectCoordinator / routine completion is gated by Stage A + Stage B before closing",
    () =>
      Effect.gen(function*() {
        const tmpDir = yield* Effect.promise(() => makeTempDir("oa-goal-adv6-"))
        let stageBApprove = false

        try {
          const harness = makeMockWorkerHarness()
          const stageBRunner: StageBVerifierRunner = ({ freshInput }) => {
            if (!stageBApprove) {
              return Effect.succeed({
                rawText: JSON.stringify({
                  verdict: "rejected",
                  citedReceipts: freshInput.validReceiptIds.slice(0, 1),
                  failureChecklist: ["Nightly audit missed checking error budget SLOs."],
                  summary: "Routine audit output incomplete."
                }),
                readOnlyEnforced: true
              })
            }
            return Effect.succeed({
              rawText: JSON.stringify({
                verdict: "approved",
                citedReceipts: freshInput.validReceiptIds.slice(0, 1),
                failureChecklist: [],
                summary: "Nightly audit verified complete with all Stage A receipts."
              }),
              readOnlyEnforced: true
            })
          }

          const baseStores = Layer.mergeAll(
            SessionEventStore.layerMemory,
            TeamProjectStore.layerMemory,
            ProjectWorkspaceStore.layerMemory.pipe(
              Layer.provideMerge(TeamProjectStore.layerMemory)
            ),
            harness.backend,
            GoalVerifier.layer({ stageBRunner })
          )
          const fullLayer = ProjectCoordinator.layer.pipe(
            Layer.provideMerge(SessionHub.layer.pipe(Layer.provideMerge(baseStores)))
          )

          yield* Effect.gen(function*() {
            const teamStore = yield* TeamProjectStore
            const wsStore = yield* ProjectWorkspaceStore
            const coordinator = yield* ProjectCoordinator
            const eventStore = yield* SessionEventStore
            const accountId = "acct_adv6"

            const project = yield* teamStore.upsertProject(accountId, {
              name: "Reliability Project",
              githubRepo: "OpenAgentsInc/openagents.com"
            })
            const routine = yield* wsStore.upsertRoutine(accountId, project.id, {
              name: "Nightly SLO Audit",
              scheduleLabel: "Daily at 02:00 UTC",
              cronExpression: "0 2 * * *",
              prompt: "Audit production SLOs and generate audit-report.md",
              enabled: true
            })

            const { thread } = yield* coordinator.runRoutineNow(
              accountId,
              project.id,
              routine.id,
              { accountId, accountKind: "dev" }
            )

            // Iteration 1: Worker claims done while expected file is missing -> Stage A blocks closure!
            const iter1 = yield* coordinator.verifyAndFinalizeThread(
              accountId,
              project.id,
              thread.conversationId,
              {
                goalSpec: {
                  goalId: "goal_routine_1",
                  objective: "Audit production SLOs and write audit-report.md",
                  source: "routine",
                  routineId: routine.id,
                  projectId: project.id,
                  expectedFiles: ["audit-report.md"],
                  acceptanceCriteria: ["Includes error budget SLO table"],
                  maxIterations: 3,
                  cwd: tmpDir
                },
                assistantReply: "Nightly audit complete! Generated audit-report.md.",
                cwd: tmpDir,
                iteration: 1
              }
            )

            assert.strictEqual(iter1.report.stageA.passed, false)
            assert.strictEqual(iter1.report.status, "active")
            assert.strictEqual(iter1.outcome.triageState, "working")
            assert.strictEqual(iter1.outcome.goalReopened, true)
            assert.strictEqual(iter1.outcome.routineStatusUpdated, "auditing")
            // Confirm coordinator dispatched follow-up reopen turn with failure checklist!
            assert.isTrue(
              harness.sentTasks.some((t) => t.task.includes("audit-report.md"))
            )

            // Iteration 2: File exists now (Stage A passes), but Stage B rejects missing SLO check!
            yield* Effect.promise(() =>
              fs.writeFile(path.join(tmpDir, "audit-report.md"), "# Draft\nWIP\n", "utf8")
            )
            const iter2 = yield* coordinator.verifyAndFinalizeThread(
              accountId,
              project.id,
              thread.conversationId,
              {
                goalSpec: {
                  goalId: "goal_routine_1",
                  objective: "Audit production SLOs and write audit-report.md",
                  source: "routine",
                  routineId: routine.id,
                  projectId: project.id,
                  expectedFiles: ["audit-report.md"],
                  acceptanceCriteria: ["Includes error budget SLO table"],
                  maxIterations: 2,
                  cwd: tmpDir
                },
                assistantReply: "Updated audit-report.md.",
                cwd: tmpDir,
                iteration: 2
              }
            )

            assert.strictEqual(iter2.report.stageA.passed, true)
            assert.strictEqual(iter2.report.stageB?.verdict, "rejected")
            assert.strictEqual(iter2.report.status, "budget_limited")
            assert.strictEqual(iter2.outcome.triageState, "waiting_on_user")
            assert.strictEqual(iter2.outcome.routineStatusUpdated, "budget_limited")

            const wsAfterBudget = yield* wsStore.getWorkspace(accountId, project.id)
            const routineAfterBudget = wsAfterBudget?.routines.find((r) => r.id === routine.id)
            assert.strictEqual(routineAfterBudget?.lastStatus, "budget_limited")

            // Iteration 3 (after genuine fix & Stage B approval): closes cleanly!
            stageBApprove = true
            yield* Effect.promise(() =>
              fs.writeFile(
                path.join(tmpDir, "audit-report.md"),
                "# Nightly SLO Audit\n## Error Budget\n99.98% availability.\n",
                "utf8"
              )
            )
            const iter3 = yield* coordinator.verifyAndFinalizeThread(
              accountId,
              project.id,
              thread.conversationId,
              {
                goalSpec: {
                  goalId: "goal_routine_1",
                  objective: "Audit production SLOs and write audit-report.md",
                  source: "routine",
                  routineId: routine.id,
                  projectId: project.id,
                  expectedFiles: ["audit-report.md"],
                  acceptanceCriteria: ["Includes error budget SLO table"],
                  maxIterations: 3,
                  cwd: tmpDir
                },
                assistantReply: "Added full error budget SLO table to audit-report.md.",
                cwd: tmpDir,
                iteration: 3
              }
            )

            assert.strictEqual(iter3.report.stageA.passed, true)
            assert.strictEqual(iter3.report.stageB?.verdict, "approved")
            assert.strictEqual(iter3.report.status, "complete")
            assert.strictEqual(iter3.outcome.triageState, "ready_for_review")
            assert.strictEqual(iter3.outcome.routineStatusUpdated, "completed")

            const wsFinal = yield* wsStore.getWorkspace(accountId, project.id)
            const routineFinal = wsFinal?.routines.find((r) => r.id === routine.id)
            assert.strictEqual(routineFinal?.lastStatus, "completed")

            // Verify all 3 immutable verification receipts persisted in turnEvents
            const events = yield* loadAllConversationEvents(
              eventStore,
              accountId,
              thread.conversationId
            )
            const storedReceipts = extractGoalVerificationReceipts(events)
            assert.strictEqual(storedReceipts.length, 3)
            assert.strictEqual(storedReceipts[2]?.status, "complete")
          }).pipe(Effect.provide(fullLayer))
        } finally {
          yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
        }
      })
  )

  it.effect(
    "UI quiet metadata check: under-message (i) renders Stage A + Stage B receipts ONLY when present & expanded, and renders zero extra chrome when absent",
    () =>
      Effect.gen(function*() {
        const sampleReport: GoalVerificationReport = {
          kind: GOAL_VERIFICATION_RECEIPT_KIND,
          goalId: "goal_ui_123",
          turnId: "trn_ui_1",
          iteration: 2,
          maxIterations: 3,
          status: "complete",
          objective: "Verify build and tests",
          stageA: {
            passed: true,
            checks: [
              {
                receiptId: "stageA:verify_command:1",
                kind: "verify_command",
                label: "Verification command",
                passed: true,
                summary: "Command `pnpm test` exited 0 in 312ms.",
                command: "pnpm test",
                exitCode: 0,
                durationMs: 312
              },
              {
                receiptId: "stageA:git_state:1",
                kind: "git_state",
                label: "Git branch & push state",
                passed: true,
                summary: "Verified branch=main, HEAD=abc123def456, pushed=yes.",
                branch: "main",
                headSha: "abc123def4567890",
                pushed: true
              }
            ],
            failureChecklist: [],
            durationMs: 350,
            checkedAt: 1_750_000_000_000
          },
          stageB: {
            receiptId: "stageB:verdict:2",
            verdict: "approved",
            citedReceipts: ["stageA:verify_command:1", "stageA:git_state:1"],
            validCitedReceipts: ["stageA:verify_command:1", "stageA:git_state:1"],
            failureChecklist: [],
            summary: "Independent read-only audit approved against Stage A receipts.",
            readOnlyEnforced: true,
            durationMs: 120,
            verifiedAt: 1_750_000_000_120
          },
          failureChecklist: [],
          verifiedAt: 1_750_000_000_120
        }

        const HarnessProps = Schema.Struct({
          hasVerification: Schema.Boolean
        })
        const HarnessComponent = Html.component({
          name: "VerificationMetaHarness",
          props: HarnessProps,
          model: Schema.Struct({}),
          message: Schema.Never
        }).make({
          init: () => ({}),
          update: {},
          view: (h) => {
            const msg: ChatMessage = {
              id: "msg-verify-1",
              role: "assistant",
              turn: 1,
              thinking: "",
              text: "Completed requested changes.",
              tools: [],
              ending: "finished",
              streaming: false,
              ...(h.props.hasVerification ? { verification: sampleReport } : {})
            }
            return h.div.children(
              renderMessageRow(h, msg, {
                infoText: "gemini-4-neon · 180.0 tok/s · 310ms TTFT"
              })
            )
          }
        })

        // 1. Without verification receipts: clicking (i) opens model info and renders ZERO verification drawer
        yield* Effect.gen(function*() {
          const playPlain = yield* HtmlPlay.make(HarnessComponent, { hasVerification: false })
          yield* TestClock.adjust("20 millis")
          yield* playPlain.expect(Locator.testId("message-verification-receipts")).toBeAbsent()
          const plainInfoBtn = HtmlLocator.role("button", { name: "Model info" })
          yield* playPlain.click(plainInfoBtn)
          yield* TestClock.adjust("20 millis")
          yield* playPlain.expect(plainInfoBtn).toHaveAttribute("aria-expanded", "true")
          yield* playPlain
            .expect(Locator.testId("message-info-meta"))
            .toHaveText("gemini-4-neon · 180.0 tok/s · 310ms TTFT")
          yield* playPlain.expect(Locator.testId("message-verification-receipts")).toBeAbsent()
        }).pipe(Effect.provide(TestHost.layer()))

        // 2. With verification receipts: collapsed by default (zero unsolicited chrome), expands quietly on (i) click
        yield* Effect.gen(function*() {
          const playVerified = yield* HtmlPlay.make(HarnessComponent, { hasVerification: true })
          yield* TestClock.adjust("20 millis")
          yield* playVerified.expect(Locator.testId("message-verification-receipts")).toBeAbsent()

          const verifiedInfoBtn = HtmlLocator.role("button", { name: "Model info" })
          yield* playVerified.click(verifiedInfoBtn)
          yield* TestClock.adjust("20 millis")
          yield* playVerified.expect(verifiedInfoBtn).toHaveAttribute("aria-expanded", "true")
          yield* playVerified.expect(Locator.testId("message-verification-receipts")).toExist()
          yield* playVerified
            .expect(Locator.testId("verification-status-summary"))
            .toHaveText("Verification · complete · iter 2/3")
          yield* playVerified
            .expect(Locator.testId("verification-check-stageA:verify_command:1"))
            .toExist()
          yield* playVerified
            .expect(Locator.testId("verification-check-stageA:git_state:1"))
            .toExist()
          yield* playVerified.expect(Locator.testId("verification-stage-b")).toExist()
          yield* playVerified
            .expect(Locator.testId("verification-cited-receipts"))
            .toHaveText("Cited receipts: stageA:verify_command:1, stageA:git_state:1")
        }).pipe(Effect.provide(TestHost.layer()))

        // Round-trip turnEvents envelope codec sanity check
        const envelope = encodeGoalVerificationReceiptForTurnEvent(sampleReport)
        const extracted = extractGoalVerificationReceipts([envelope])
        assert.strictEqual(extracted.length, 1)
        assert.strictEqual(extracted[0]?.goalId, "goal_ui_123")
      }))

  it.effect(
    "Judge Channel-Break Law (#14380): buildGoalReopenPrompt leaks 0 chars of Stage-B subjective summary, redacts Stage-A secrets, and preserves full UI receipt",
    () =>
      Effect.sync(() => {
        const subjectiveRubric =
          "SUBJECTIVE_JUDGE_RUBRIC_7742: candidate style feels rushed; prefer idiomatic helper factoring."
        const spec = normalizeGoalSpec({
          goalId: "goal_q65_channel_break",
          objective: "Pass unit suite cleanly",
          source: "slash_goal",
          acceptanceCriteria: ["Exit code 0 on pnpm test", "Zero leaked tokens in logs"],
          verifyCommands: ["pnpm test"]
        })

        // 1. Stage-B verdict with empty failureChecklist MUST NOT copy subjective summary into checklist
        const parsedStageB = parseStageBVerdictResponse({
          rawText: JSON.stringify({
            verdict: "rejected",
            citedReceipts: ["stageA:verify_command:1"],
            failureChecklist: [],
            summary: subjectiveRubric
          }),
          validReceiptIds: ["stageA:verify_command:1"],
          receiptId: "stageB:verdict:1",
          readOnlyEnforced: true,
          durationMs: 12,
          verifiedAt: 1_700_000_000_000
        })
        assert.strictEqual(parsedStageB.summary, subjectiveRubric)
        assert.isFalse(parsedStageB.failureChecklist.some((c) => c.includes("SUBJECTIVE_JUDGE_RUBRIC_7742")))

        const reportStageBRejected: GoalVerificationReport = {
          kind: GOAL_VERIFICATION_RECEIPT_KIND,
          goalId: spec.goalId,
          iteration: 1,
          maxIterations: 3,
          status: "active",
          objective: spec.objective,
          stageA: {
            passed: true,
            checks: [
              {
                receiptId: "stageA:verify_command:1",
                kind: "verify_command",
                label: "pnpm test",
                passed: true,
                summary: "Command exited 0",
                exitCode: 0
              }
            ],
            failureChecklist: [],
            durationMs: 15,
            checkedAt: 1_700_000_000_000
          },
          stageB: parsedStageB,
          failureChecklist: [...parsedStageB.failureChecklist, subjectiveRubric],
          verifiedAt: 1_700_000_000_000
        }

        const reopenFromStageB = buildGoalReopenPrompt(spec, reportStageBRejected)
        assert.notInclude(reopenFromStageB, subjectiveRubric)
        assert.notInclude(reopenFromStageB, "SUBJECTIVE_JUDGE_RUBRIC_7742")
        assert.include(reopenFromStageB, "Exit code 0 on pnpm test")
        assert.include(reopenFromStageB, "stageA:verify_command:1")

        // Human UI turnEvents envelope preserves full Stage-B summary intact
        const uiEnv = encodeGoalVerificationReceiptForTurnEvent(reportStageBRejected)
        const roundTripped = extractGoalVerificationReceipts([uiEnv])
        assert.strictEqual(roundTripped[0]?.stageB?.summary, subjectiveRubric)

        // 2. Stage-A failure includes exitCode + secret-redacted outputTail
        const reportStageAFailed: GoalVerificationReport = {
          kind: GOAL_VERIFICATION_RECEIPT_KIND,
          goalId: spec.goalId,
          iteration: 1,
          maxIterations: 3,
          status: "active",
          objective: spec.objective,
          stageA: {
            passed: false,
            checks: [
              {
                receiptId: "stageA:verify_command:1",
                kind: "verify_command",
                label: "pnpm test",
                passed: false,
                summary: "pnpm test exited with code 1",
                exitCode: 1,
                outputTail:
                  "FAIL auth.test.ts: leaked sk-proj-AbCdEfGhIjKlMnOpQrStUv1234 and ghp_SecretGitHubToken987654 and Bearer topSecretJwtTokenValue999"
              }
            ],
            failureChecklist: ["pnpm test exited with code 1"],
            durationMs: 22,
            checkedAt: 1_700_000_000_000
          },
          failureChecklist: ["pnpm test exited with code 1"],
          verifiedAt: 1_700_000_000_000
        }

        const reopenFromStageA = buildGoalReopenPrompt(spec, reportStageAFailed)
        assert.include(reopenFromStageA, "(exit=1)")
        assert.include(reopenFromStageA, "[REDACTED_KEY]")
        assert.include(reopenFromStageA, "[REDACTED_GH_TOKEN]")
        assert.include(reopenFromStageA, "Bearer [REDACTED_TOKEN]")
        assert.notInclude(reopenFromStageA, "sk-proj-AbCdEfGhIjKlMnOpQrStUv1234")
        assert.notInclude(reopenFromStageA, "ghp_SecretGitHubToken987654")
        assert.notInclude(reopenFromStageA, "topSecretJwtTokenValue999")
      })
  )
})
