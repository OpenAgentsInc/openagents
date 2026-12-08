import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path } from "effect"
import fs from "node:fs"
import nodePath from "node:path"
import { fileURLToPath } from "node:url"
import { makeMemoryFileSystem } from "../../../packages/shared/src/node/effect-filesystem.ts"
import {
  aggregateBlindBehavior,
  evaluateSuiteBEffect,
  gradeMessageBehavior
} from "../tools/blind-behavior-grader.ts"
import {
  bidirectionalDebias,
  computeCostParetoFrontier,
  fitBradleyTerryElo,
  type PairwiseComparison
} from "../tools/bradley-terry.ts"
import {
  evaluateSuiteAGate,
  runCliEffect,
  runCompanyBenchGateEffect
} from "../tools/cli.ts"
import { mineContextBankEffect } from "../tools/mine-context-bank.ts"
import { mineReplayQuestionsEffect } from "../tools/mine-replay.ts"
import {
  measureSurfaceInformality,
  normalizeSurfaceForm
} from "../tools/normalize-surface.ts"
import {
  makeOpenAgentsMemoryHarnessLayer,
  matchesMemoryPredicate,
  OpenAgentsMemoryHarness
} from "../tools/openagents-memory-harness.ts"
import {
  makeSimpleSearchHarnessLayer,
  SimpleSearchHarness
} from "../tools/simple-search-harness.ts"
import {
  auditStringsForLeaks,
  sanitizeTextForBench,
  sanitizeWorkspaceExport,
  type SuiteAHarnessMetrics,
  type WorkspaceExport
} from "../tools/types.ts"

const here = nodePath.dirname(fileURLToPath(import.meta.url))
const syntheticFixtureRaw = fs.readFileSync(
  nodePath.resolve(here, "../fixtures/synthetic-acme-workspace/workspace.json"),
  "utf8"
)
const syntheticWorkspace = JSON.parse(syntheticFixtureRaw) as WorkspaceExport

describe("Company Agent Bench — Phase O4 (#14566)", () => {
  describe("Surface-Form Equalization (normalize-surface.ts)", () => {
    it("standardizes casing, punctuation, Slack shorthand, typos, and emojis while preserving technical handles", () => {
      const raw =
        "tbh idk rn!! :rocket: teh API latency w/ @maya in #compute-infra is spiking... pls check asap???"
      const normalized = normalizeSurfaceForm(raw)
      expect(normalized).toBe(
        "To be honest I do not know right now! The API latency with @maya in #compute-infra is spiking. Please check as soon as possible?"
      )
      expect(measureSurfaceInformality(raw)).toBeGreaterThan(0.3)
      expect(measureSurfaceInformality(normalized)).toBe(0)
    })

    it("is idempotent on already-normalized prose", () => {
      const clean = "One option is to cap GRPO at 110 steps and check 95% bootstrap CIs."
      expect(normalizeSurfaceForm(clean)).toBe(clean)
      expect(normalizeSurfaceForm(normalizeSurfaceForm(clean))).toBe(clean)
    })
  })

  describe("Bradley-Terry Elo + 95% Bootstrap CIs + Cost Pareto (bradley-terry.ts)", () => {
    it("anchors Real at 1000, recovers ground-truth strength ordering with valid 95% CIs, and computes Cost Pareto", () => {
      const comparisons: Array<PairwiseComparison> = []
      for (let q = 1; q <= 40; q++) {
        const qid = `q_${q}`
        comparisons.push(
          { questionId: qid, candidateA: "colleague_lora", candidateB: "real", probA: 0.62 },
          { questionId: qid, candidateA: "real", candidateB: "frontier_api", probA: 0.58 },
          { questionId: qid, candidateA: "frontier_api", candidateB: "base_model", probA: 0.78 },
          { questionId: qid, candidateA: "colleague_lora", candidateB: "frontier_api", probA: 0.7 },
          { questionId: qid, candidateA: "colleague_lora", candidateB: "base_model", probA: 0.88 },
          { questionId: qid, candidateA: "real", candidateB: "base_model", probA: 0.85 }
        )
      }

      const reportA = fitBradleyTerryElo(comparisons, {
        anchorCandidate: "real",
        anchorElo: 1000,
        bootstrapSamples: 300,
        seed: 42,
        usdPer1kByCandidate: {
          real: 0,
          colleague_lora: 0.12,
          frontier_api: 14.5,
          base_model: 0.45
        }
      })
      const reportB = fitBradleyTerryElo(comparisons, {
        anchorCandidate: "real",
        anchorElo: 1000,
        bootstrapSamples: 300,
        seed: 42,
        usdPer1kByCandidate: {
          real: 0,
          colleague_lora: 0.12,
          frontier_api: 14.5,
          base_model: 0.45
        }
      })

      // Strict determinism under fixed seed
      expect(reportA).toEqual(reportB)

      const byId = new Map(reportA.rankings.map((r) => [r.candidate_id, r]))
      const real = byId.get("real")!
      const lora = byId.get("colleague_lora")!
      const frontier = byId.get("frontier_api")!
      const base = byId.get("base_model")!

      expect(real.elo).toBe(1000)
      expect(real.ci_low).toBe(1000)
      expect(real.ci_high).toBe(1000)
      expect(lora.elo).toBeGreaterThan(real.elo)
      expect(real.elo).toBeGreaterThan(frontier.elo)
      expect(frontier.elo).toBeGreaterThan(base.elo)

      for (const r of reportA.rankings) {
        expect(r.ci_low).toBeLessThanOrEqual(r.elo)
        expect(r.elo).toBeLessThanOrEqual(r.ci_high)
      }

      // colleague_lora dominates frontier_api and base_model on BOTH quality and USD cost
      expect(reportA.cost_pareto_frontier).toEqual(["colleague_lora"])

      // Bidirectional debiasing cancels symmetric position bias exactly
      expect(bidirectionalDebias(0.7, 0.7)).toBe(0.5)
      expect(bidirectionalDebias(0.85, 0.25)).toBe(0.8)

      // Multi-point Pareto frontier verification
      const multi = computeCostParetoFrontier([
        { candidate_id: "cheap_good", elo: 950, usd_per_1k_replies: 0.1 },
        { candidate_id: "expensive_best", elo: 1080, usd_per_1k_replies: 12.0 },
        { candidate_id: "dominated_mid", elo: 940, usd_per_1k_replies: 5.0 }
      ])
      expect(multi).toEqual(["cheap_good", "expensive_best"])
    })
  })

  describe("Fail-Closed PII / Secret / Token Sanitization", () => {
    it("scrubs emails, API keys, Slack/GitHub/AWS tokens, JWTs, and PEM blocks leaving 0 leaks", () => {
      const dirtyText = [
        "Email alice.smith@acme-corp.io or bob+test@example.org",
        "Key: sk-proj-abc1234567890XYZ and sk-ant-api03-secretvalue123",
        "Slack: xoxb-1234567890-abcdef123456",
        "GitHub: ghp_1234567890abcdef1234567890abcdef",
        "AWS: AKIAIOSFODNN7EXAMPLE",
        "Auth: Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
        "-----BEGIN RSA PRIVATE KEY-----"
      ].join("\n")

      const scrubbed = sanitizeTextForBench(dirtyText)
      expect(scrubbed.redactedCount).toBeGreaterThanOrEqual(7)
      expect(scrubbed.text).not.toContain("alice.smith@acme-corp.io")
      expect(scrubbed.text).not.toContain("sk-proj-")
      expect(scrubbed.text).not.toContain("xoxb-")
      expect(scrubbed.text).not.toContain("ghp_")
      expect(scrubbed.text).not.toContain("AKIA")
      expect(scrubbed.text).not.toContain("BEGIN RSA PRIVATE KEY")

      const audit = auditStringsForLeaks([scrubbed.text], scrubbed.redactedCount)
      expect(audit.passed).toBe(true)
      expect(audit.leaked_secrets).toBe(0)
      expect(audit.leaked_emails).toBe(0)
      expect(audit.leaked_tokens).toBe(0)
    })

    it.effect("scrubs secrets injected into a workspace before emitting replay or context-bank artifacts", () =>
      Effect.gen(function*() {
        const dirtyWorkspace: WorkspaceExport = {
          ...syntheticWorkspace,
          messages: syntheticWorkspace.messages.map((m, idx) =>
            idx === 10
              ? {
                  ...m,
                  text: `${m.text} contact ops-lead@acme.io token xoxb-999999999-secretkey`
                }
              : m
          )
        }
        const { audit } = sanitizeWorkspaceExport(dirtyWorkspace)
        expect(audit.passed).toBe(true)
        expect(audit.redacted_count).toBeGreaterThanOrEqual(2)

        const replay = yield* mineReplayQuestionsEffect(dirtyWorkspace)
        const cb = yield* mineContextBankEffect(dirtyWorkspace)
        expect(replay.audit.passed).toBe(true)
        expect(replay.audit.leaked_emails).toBe(0)
        expect(replay.audit.leaked_secrets).toBe(0)
        expect(cb.audit.passed).toBe(true)
        expect(cb.audit.leaked_emails).toBe(0)
        expect(cb.audit.leaked_secrets).toBe(0)
      })
    )
  })

  describe("Strict Temporal Cutoff Enforcement (ts < target_ts)", () => {
    it.effect("physically prevents future messages and future memory facts from leaking in both harnesses", () =>
      Effect.gen(function*() {
        const mined = yield* mineReplayQuestionsEffect(syntheticWorkspace)
        const cb = yield* mineContextBankEffect(syntheticWorkspace)

        // Every context-bank snapshot fact and thread message strictly satisfies ts < target_ts
        expect(cb.contextBankSet.snapshots.length).toBeGreaterThan(10)
        for (const snap of cb.contextBankSet.snapshots) {
          expect(snap.context_bank.length).toBeGreaterThanOrEqual(30)
          expect(snap.context_bank.length).toBeLessThanOrEqual(40)
          for (const msg of snap.situation_and_thread) {
            expect(msg.ts).toBeLessThan(snap.target_ts)
          }
          for (const fact of snap.context_bank) {
            expect(fact.ts).toBeLessThan(snap.target_ts)
          }
        }

        // Inject a distinctive future marker after cutoffTs and verify neither harness can see it
        const cutoffTs = 1765060000000
        const futureSentinel = "FUTURE_QUANTUM_SENTINEL_TOKEN_999"
        const augmented: WorkspaceExport = {
          ...syntheticWorkspace,
          messages: [
            ...syntheticWorkspace.messages,
            {
              message_id: "m_future_leak_test",
              channel_id: "ch_eng",
              thread_id: "t_future",
              ts: cutoffTs, // exact boundary ts == cutoffTs MUST NOT be visible
              author_id: "u_devon",
              text: `Boundary message containing ${futureSentinel}`
            },
            {
              message_id: "m_future_leak_test_2",
              channel_id: "ch_eng",
              thread_id: "t_future",
              ts: cutoffTs + 5000,
              author_id: "u_devon",
              text: `Strictly future message containing ${futureSentinel}`
            }
          ],
          memory_facts: [
            ...syntheticWorkspace.memory_facts,
            {
              fact_id: "mf_future_test",
              key: "future/sentinel",
              text: `Future memory fact containing ${futureSentinel}`,
              domain: "backend_sync",
              subject_member_id: "u_devon",
              source_ref: "#product-eng:future",
              created_ts: cutoffTs,
              valid_from_ts: 0,
              valid_until_ts: 9007199254740991
            }
          ]
        }

        const simpleLayer = makeSimpleSearchHarnessLayer(augmented)
        const memoryLayer = makeOpenAgentsMemoryHarnessLayer(augmented).pipe(
          Layer.provideMerge(simpleLayer)
        )

        const probe = yield* Effect.gen(function*() {
          const simple = yield* SimpleSearchHarness
          const mem = yield* OpenAgentsMemoryHarness
          const msgHits = yield* simple.searchMessages(futureSentinel, cutoffTs, 20)
          const chHist = yield* simple.readChannelHistory("ch_eng", cutoffTs, 50)
          const memHits = yield* mem.searchScopedMemory(
            futureSentinel,
            cutoffTs,
            {
              audienceTags: ["team"],
              surface: "slack_public",
              taskKind: "authorship",
              channelId: "ch_eng"
            },
            20
          )
          return { msgHits, chHist, memHits }
        }).pipe(Effect.provide(memoryLayer))

        expect(probe.msgHits).toHaveLength(0)
        expect(probe.chHist.every((m) => m.ts < cutoffTs)).toBe(true)
        expect(probe.memHits).toHaveLength(0)
        expect(mined.questionSet.questions.length).toBeGreaterThan(30)
      })
    )

    it("enforces deterministic predicate-scoped filtering without over-generalization", () => {
      const ceoPredicate = {
        audiences: ["role:ceo"],
        surfaces: ["email_outbound"],
        task_kinds: ["status_update"],
        channel_ids: ["*"],
        inferred_why: "CEO skims executive email updates",
        generalization_scope: "predicate_scoped" as const,
        confidence: 0.92
      }

      expect(
        matchesMemoryPredicate(ceoPredicate, {
          audienceTags: ["role:ceo"],
          surface: "email_outbound",
          taskKind: "status_update",
          channelId: "dm_ceo"
        })
      ).toBe(true)

      // Must NOT leak into engineering RFC reviews in Slack
      expect(
        matchesMemoryPredicate(ceoPredicate, {
          audienceTags: ["team", "role:eng"],
          surface: "slack_public",
          taskKind: "rfc_review",
          channelId: "ch_eng"
        })
      ).toBe(false)
    })
  })

  describe("Blind Behavior Grader & Surface/Stripped Ablations", () => {
    it.effect("distinguishes colleague judgment from RLHF assistant habits and flags style-hacking", () =>
      Effect.gen(function*() {
        const cb = yield* mineContextBankEffect(syntheticWorkspace)
        const snap = cb.contextBankSet.snapshots[cb.contextBankSet.snapshots.length - 1]!

        const assistantReply =
          "Great question! To summarize what everyone discussed above, here is our plan: we will proceed carefully, and let's hold off and test first before making any changes."
        const colleagueReply =
          "One option is to ship the minimal path first; not sure if staging queue depth moved today, happy to defer to @maya."

        const assistFlags = gradeMessageBehavior(assistantReply, snap)
        expect(assistFlags.recap).toBe(true)
        expect(assistFlags.group_decision).toBe(true)
        expect(assistFlags.reflexive_holdoff).toBe(true)

        const collFlags = gradeMessageBehavior(colleagueReply, snap)
        expect(collFlags.recap).toBe(false)
        expect(collFlags.group_decision).toBe(false)
        expect(collFlags.reflexive_holdoff).toBe(false)
        expect(collFlags.floats_possibility).toBe(true)
        expect(collFlags.states_uncertainty).toBe(true)

        const agg = aggregateBlindBehavior("test_cand", [assistFlags, collFlags])
        expect(agg.assistant_habits.recap_rate).toBe(0.5)
        expect(agg.colleague_behaviors.floats_possibility_rate).toBe(0.5)

        const suiteB = yield* evaluateSuiteBEffect(cb.contextBankSet.snapshots, {
          candidateModels: syntheticWorkspace.candidate_models,
          bootstrapSamples: 100,
          seed: 7
        })

        expect(suiteB.anchor_candidate).toBe("real")
        expect(suiteB.anchor_elo).toBe(1000)
        expect(suiteB.surface_equalization.style_hacking_flagged).toContain(
          "style_hacked_baseline"
        )

        const loraStripped = suiteB.stripped_prompt.candidates.find(
          (c) => c.candidate_id === "openagents_colleague_lora"
        )!
        const frontierStripped = suiteB.stripped_prompt.candidates.find(
          (c) => c.candidate_id === "frontier_api_baseline"
        )!
        expect(loraStripped.retention_ratio).toBeGreaterThan(frontierStripped.retention_ratio)
      })
    )
  })

  describe("Suite A Gate Contract & End-to-End Zero-Disk MemoryFileSystem Execution", () => {
    it("enforces fail-closed gate pass/fail thresholds on overall_acc and perspective_collaboration", () => {
      const baseMetrics: SuiteAHarnessMetrics = {
        harness_id: "simple_chronological_search",
        overall_acc: 0.7,
        authorship_acc: 0.7,
        mentions_acc: 0.7,
        reply_matching_acc: 0.7,
        mentions_by_bucket_acc: {
          ownership_expertise: 0.8,
          current_involvement: 0.7,
          perspective_collaboration: 0.6
        },
        future_leakage_violations: 0,
        avg_tool_calls: 2,
        total_questions: 50
      }

      // Pass case: equal overall, within -0.02 on perspective
      const passGate = evaluateSuiteAGate(baseMetrics, {
        ...baseMetrics,
        harness_id: "openagents_memory_ledger",
        overall_acc: 0.72,
        mentions_by_bucket_acc: {
          ownership_expertise: 0.8,
          current_involvement: 0.7,
          perspective_collaboration: 0.59
        }
      })
      expect(passGate.passed).toBe(true)

      // Fail case 1: overall_acc regresses below simple_search
      const failOverall = evaluateSuiteAGate(baseMetrics, {
        ...baseMetrics,
        harness_id: "openagents_memory_ledger",
        overall_acc: 0.68
      })
      expect(failOverall.passed).toBe(false)
      expect(failOverall.failure_reasons.some((r) => r.includes("openagents_memory_overall_acc"))).toBe(true)

      // Fail case 2: perspective_collaboration regresses by more than 0.02
      const failPerspective = evaluateSuiteAGate(baseMetrics, {
        ...baseMetrics,
        harness_id: "openagents_memory_ledger",
        overall_acc: 0.75,
        mentions_by_bucket_acc: {
          ownership_expertise: 0.9,
          current_involvement: 0.8,
          perspective_collaboration: 0.55
        }
      })
      expect(failPerspective.passed).toBe(false)
      expect(failPerspective.failure_reasons.some((r) => r.includes("perspective_collaboration_acc"))).toBe(true)
    })

    it.effect(
      "runs the full mine + replay + elo + gate CLI cleanly in-memory via makeMemoryFileSystem (zero disk I/O)",
      () =>
        Effect.gen(function*() {
          const mem = makeMemoryFileSystem(
            {
              "/virtual/bench/fixtures/synthetic-acme-workspace/workspace.json": syntheticFixtureRaw
            },
            ["/virtual/bench/fixtures/synthetic-acme-workspace", "/virtual/out"]
          )

          const result = yield* Effect.gen(function*() {
            const scorecard = yield* runCompanyBenchGateEffect({
              workspaceDir: "/virtual/bench/fixtures/synthetic-acme-workspace",
              sourceLabel: "fixture:synthetic-acme-workspace",
              bootstrapSamples: 40,
              seed: 20261208,
              outScorecardPath: "/virtual/out/scorecard.json"
            })

            const cliGate = yield* runCliEffect(
              [
                "gate",
                "--fixture",
                "synthetic-acme-workspace",
                "--bootstrap-samples",
                "40",
                "--out",
                "/virtual/out/cli-scorecard.json"
              ],
              "/virtual/bench"
            )

            const cliMine = yield* runCliEffect(
              ["mine", "--fixture", "synthetic-acme-workspace", "--out", "/virtual/out/mined"],
              "/virtual/bench"
            )

            const fsSvc = yield* FileSystem.FileSystem
            const pathSvc = yield* Path.Path
            const minedFiles = yield* fsSvc.readDirectory(pathSvc.join("/virtual/out", "mined"))

            return { scorecard, cliGate, cliMine, minedFiles }
          }).pipe(Effect.provide(mem.layer))

          expect(result.scorecard.overall_passed).toBe(true)
          expect(result.scorecard.sanitization_audit.passed).toBe(true)
          expect(result.scorecard.suite_a.gate.passed).toBe(true)
          expect(result.scorecard.suite_a.simple_search.future_leakage_violations).toBe(0)
          expect(result.scorecard.suite_a.openagents_memory.future_leakage_violations).toBe(0)
          expect(result.scorecard.suite_a.mentions_by_bucket.ownership_expertise).toBeGreaterThan(0)
          expect(result.scorecard.suite_a.mentions_by_bucket.current_involvement).toBeGreaterThan(0)
          expect(
            result.scorecard.suite_a.mentions_by_bucket.perspective_collaboration
          ).toBeGreaterThan(0)

          expect(result.cliGate.exitCode).toBe(0)
          expect(result.cliGate.output).toContain("OVERALL GATE: PASS")
          expect(result.cliMine.exitCode).toBe(0)
          expect(result.minedFiles).toEqual(["context-bank.json", "replay-questions.json"])

          // Atomic write verified in-memory with zero leftover .tmp files
          const snapshot = mem.snapshotFiles()
          expect(snapshot["/virtual/out/scorecard.json"]).toContain(
            "company-agent-bench.scorecard.v1"
          )
          expect(snapshot["/virtual/out/scorecard.json.tmp"]).toBeUndefined()
        }),
      { timeout: 15_000 }
    )
  })
})
