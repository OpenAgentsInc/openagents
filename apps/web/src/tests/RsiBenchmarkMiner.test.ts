import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { ActionInvokeService, type ActionCallerContext } from "../server/ActionInvokeService.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"

const testCaller: ActionCallerContext = {
  accountId: "acct_w4_miner",
  kind: "person",
  label: "W4 Miner",
  email: "w4@openagents.com",
  sessionId: "ses_w4",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

describe("RSI-W4 (#14718) — Cold-Start Benchmark Miners (Git PRs, ATIF-v1.8, Support Threads)", () => {
  it("1. mineFromGitHistory mines >= 3 real (baseSha, postMergeTestDiff) PR tasks from a git repo, seals Dev/Confirm/Vault, auto-onboards via openagents.rsi_chat.onboard, and fails closed on secrets", async () => {
    const repoDir = mkdtempSync(join(tmpdir(), "oa-w4-git-miner-"))
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir })
      execFileSync("git", ["config", "user.email", "w4@openagents.com"], { cwd: repoDir })
      execFileSync("git", ["config", "user.name", "W4 Miner"], { cwd: repoDir })

      mkdirSync(join(repoDir, "src"), { recursive: true })
      mkdirSync(join(repoDir, "tests"), { recursive: true })
      writeFileSync(
        join(repoDir, "src/math.mjs"),
        "export const add = (a, b) => a - b;\nexport const mul = (a, b) => a + b;\nexport const sub = (a, b) => a + b;\n",
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "chore: initial buggy math"], { cwd: repoDir })

      // Commit 1: fix add + add test
      writeFileSync(
        join(repoDir, "src/math.mjs"),
        "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a + b;\nexport const sub = (a, b) => a + b;\n",
        "utf8"
      )
      writeFileSync(
        join(repoDir, "tests/add.test.mjs"),
        "import assert from 'node:assert/strict';\nimport { add } from '../src/math.mjs';\nassert.equal(add(2, 3), 5);\n",
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "fix(math): repair add implementation"], { cwd: repoDir })

      // Commit 2: docs-only commit (should be ignored by miner because no test diff)
      writeFileSync(join(repoDir, "README.md"), "# Math Lib\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "docs: add readme"], { cwd: repoDir })

      // Commit 3: fix mul + mul test
      writeFileSync(
        join(repoDir, "src/math.mjs"),
        "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\nexport const sub = (a, b) => a + b;\n",
        "utf8"
      )
      writeFileSync(
        join(repoDir, "tests/mul.test.mjs"),
        "import assert from 'node:assert/strict';\nimport { mul } from '../src/math.mjs';\nassert.equal(mul(3, 4), 12);\n",
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "fix(math): repair mul implementation"], { cwd: repoDir })

      // Commit 4: fix sub + sub test
      writeFileSync(
        join(repoDir, "src/math.mjs"),
        "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\nexport const sub = (a, b) => a - b;\n",
        "utf8"
      )
      writeFileSync(
        join(repoDir, "tests/sub.test.mjs"),
        "import assert from 'node:assert/strict';\nimport { sub } from '../src/math.mjs';\nassert.equal(sub(9, 4), 5);\n",
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "fix(math): repair sub implementation"], { cwd: repoDir })

      const synthCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.NodeLive))
      )
      const synth = Context.get(synthCtx, RsiBenchmarkSynthesizer)

      const mined = await Effect.runPromise(
        synth.mineFromGitHistory({
          repoDir,
          repoSlug: "acme/math",
          slug: "math-git-mined"
        })
      )
      expect(mined.source).toBe("git")
      expect(mined.minedRecordCount).toBe(3)
      expect(mined.bundle.template).toBe("T2_pr_replay_harbor")
      expect(mined.bundle.splits.dev.length).toBe(1)
      expect(mined.bundle.splits.confirm.length).toBe(1)
      expect(mined.bundle.splits.vault.length).toBe(1)
      expect(mined.bundle.splits.confirm[0]?.visibility).toBe("protected")

      // Verify Action Bus `openagents.rsi.mine_benchmark` & auto-mining in `openagents.rsi_chat.onboard`
      const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
      if (creditLedger.grantCredits) {
        await Effect.runPromise(
          creditLedger.grantCredits({
            accountId: testCaller.accountId,
            grantId: "grant_w4",
            amountMicros: 50_000_000,
            expiresAtMs: 4_102_444_800_000,
            grantType: "topup",
            reason: "W4 credits"
          })
        )
      }
      const actionInvoke = ActionInvokeService.makeMemory()
      const gov = WorkloadGovernanceService.makeMemory({ actionInvoke })
      const sub = AutonomousSubstrateService.makeMemory({ actionInvoke, creditLedger })
      WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: join(repoDir, ".oa-dbs") })
      WorkspaceFunctionService.makeMemory({ actionInvoke, workloadGovernance: gov, autonomousSubstrate: sub })
      WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke })

      await Effect.runPromise(
        Effect.scoped(
          Layer.build(
            Layer.mergeAll(
              RsiLoopService.layerFromEnv,
              ChatControlToolService.layerFromEnv
            ).pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(ActionInvokeService, actionInvoke),
                  Layer.succeed(RsiBenchmarkSynthesizer, synth),
                  Layer.succeed(CreditLedgerService, creditLedger)
                )
              )
            )
          )
        )
      )

      const onboardRes = await Effect.runPromise(
        actionInvoke.invoke({
          caller: testCaller,
          request: {
            action: "openagents.rsi_chat.onboard",
            scope: "account",
            scope_id: testCaller.accountId,
            input: {
              slug: "auto-git-math",
              goalStatement: "Improve math library reliability",
              workspaceDir: repoDir
            },
            options: { version: 1 }
          }
        })
      )
      const onboardObj = onboardRes.result as Record<string, unknown>
      expect(String(onboardObj["benchmarkName"])).toContain("T2_pr_replay_harbor")
      expect(onboardObj["status"]).toBe("ready")

      // Add a commit containing a secret token -> `mineFromGitHistory` fails closed with `422 secret_leak_detected`!
      const fakeOpenAiKey = ["sk-proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcdef"].join("-")
      writeFileSync(join(repoDir, "src/auth.mjs"), "export const ok = true;\n", "utf8")
      writeFileSync(
        join(repoDir, "tests/auth.test.mjs"),
        `export const leaked = "${fakeOpenAiKey}";\n`,
        "utf8"
      )
      execFileSync("git", ["add", "."], { cwd: repoDir })
      execFileSync("git", ["commit", "-m", "fix(auth): add test"], { cwd: repoDir })

      const secretErr = await Effect.runPromise(
        Effect.flip(
          synth.mineFromGitHistory({
            repoDir,
            slug: "math-secret-leak"
          })
        )
      )
      expect(secretErr.code).toBe("secret_leak_detected")
      expect(secretErr.status).toBe(422)
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it("2. mineFromAtifSessions and mineFromSupportExport enforce fail-closed secret scrubbing and ts < target_ts temporal cutoffs", async () => {
    const synthCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(RsiBenchmarkSynthesizer.NodeLive))
    )
    const synth = Context.get(synthCtx, RsiBenchmarkSynthesizer)

    const atifJsonl = [
      JSON.stringify({
        session_id: "ses_1",
        tool_name: "run_command",
        exit_code: 1,
        error: "ENOENT missing config",
        prompt: "Build the CLI bundle"
      }),
      JSON.stringify({
        session_id: "ses_2",
        role: "user",
        content: "That is wrong — fix the off-by-one pagination bug"
      }),
      JSON.stringify({
        session_id: "ses_3",
        steps: [
          { tool_name: "edit_file", status: 200 },
          { tool_name: "edit_file", status: 200, prompt: "Retry edit without syntax error" }
        ]
      })
    ].join("\n")

    const minedAtif = await Effect.runPromise(
      synth.mineFromAtifSessions({
        slug: "atif-w4-bench",
        atifJsonlText: atifJsonl
      })
    )
    expect(minedAtif.source).toBe("atif")
    expect(minedAtif.minedRecordCount).toBe(3)
    expect(minedAtif.bundle.template).toBe("T6_custom_scorer")

    // Support / Slack T4 chronological export: raw `messages` with future spoilers are sliced strictly to `ts < target_ts`
    const rawChannelExport = [
      JSON.stringify({
        case_id: "slack_1",
        channel_id: "C_ENG",
        domain: "deploy",
        messages: [
          { message_id: "m1", timestamp_ms: 1_000, author_id: "u1", text: "Canary error rate hit 8%" },
          { message_id: "m_spoiler", timestamp_ms: 2_500, author_id: "u2", text: "Post-decision spoiler" }
        ],
        context_facts: [
          { fact_id: "f1", timestamp_ms: 900, domain: "slo", text: "Halt rollout above 2% error rate" }
        ],
        target_message: { timestamp_ms: 2_000, author_id: "lead", expected_text: "Halt rollout and rollback canary" }
      }),
      JSON.stringify({
        case_id: "slack_2",
        channel_id: "C_ENG",
        domain: "deploy",
        messages: [{ message_id: "m2", timestamp_ms: 1_100, author_id: "u1", text: "All canary checks green" }],
        context_facts: [{ fact_id: "f2", timestamp_ms: 950, domain: "slo", text: "Promote healthy canary" }],
        target_message: { timestamp_ms: 2_100, author_id: "lead", expected_text: "Promote canary to production" }
      }),
      JSON.stringify({
        case_id: "slack_3",
        channel_id: "C_SEC",
        domain: "auth",
        messages: [{ message_id: "m3", timestamp_ms: 1_200, author_id: "u3", text: "Unverified OAuth redirect URI" }],
        context_facts: [{ fact_id: "f3", timestamp_ms: 980, domain: "sec", text: "Block unverified OAuth redirects" }],
        target_message: { timestamp_ms: 2_200, author_id: "lead", expected_text: "Block OAuth redirect and escalate" }
      })
    ].join("\n")

    const minedSupport = await Effect.runPromise(
      synth.mineFromSupportExport({
        slug: "slack-ops-w4",
        targetTemplate: "T4_company_operator",
        exportText: rawChannelExport
      })
    )
    expect(minedSupport.source).toBe("support")
    expect(minedSupport.minedRecordCount).toBe(3)
    const allMinedCases = [
      ...minedSupport.bundle.splits.dev,
      ...minedSupport.bundle.splits.confirm,
      ...minedSupport.bundle.splits.vault
    ]
    const slack1 = allMinedCases.find((c) => c.caseId === "slack_1")
    const slack1Priors = (slack1?.candidatePayload["priorMessages"] ?? []) as Array<Record<string, unknown>>
    expect(slack1Priors.length).toBe(1)
    expect(slack1Priors[0]?.["messageId"]).toBe("m1")

    // Pre-sliced `prior_messages` containing `timestamp_ms >= target_ts` fails closed (`422 temporal_leakage_detected`)
    const leakedExport = JSON.stringify([
      {
        case_id: "leaked_1",
        prior_messages: [{ message_id: "m_bad", timestamp_ms: 5_000, text: "Future answer" }],
        target_message: { timestamp_ms: 2_000, expected_text: "Decision" }
      }
    ])
    const temporalErr = await Effect.runPromise(
      Effect.flip(
        synth.mineFromSupportExport({
          slug: "leaked-ops",
          targetTemplate: "T4_company_operator",
          exportText: leakedExport
        })
      )
    )
    expect(temporalErr.code).toBe("temporal_leakage_detected")
    expect(temporalErr.status).toBe(422)
  })
})
