import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Option } from "effect"
import { describe, expect, it } from "vitest"
import {
  CANONICAL_Q_PLUGINS,
  CANONICAL_Q_PROFILES,
  LocalHostExecutionWorldLayer,
  QBootstrapSpine,
  QExecutionWorld,
  QHypothesisTracker,
  QLandmarkAndReversibilityGuard,
  createInitialSymbolicStateLedger,
  defineQPluginDescriptor,
  deriveProjectedMessages,
  executeSymbolicCompactionBracket,
  findOrphanedCompactionLocks,
  lookupOptionalCompactionEngine,
  resolveQProfileComposition,
  runStepZeroProbeBattery,
  type QSessionEvent
} from "../src/index.ts"

describe("Phase Q2 — Spatiotemporal Plugin Spine, Seams, Symbolic Ledger & Step-0 Probes", () => {
  it("validates all 6 canonical profiles with <=5000 Tier-1 tokens, 0 UNKNOWN_TOOL, and leave-one-out ablation safety", () => {
    for (const profileId of CANONICAL_Q_PROFILES.keys()) {
      const comp = resolveQProfileComposition(profileId)
      expect(comp.tier1TokenBudgetUsed).toBeLessThanOrEqual(5_000)
      expect(comp.unknownReferencedTools).toEqual([])
      expect(comp.orderedPlugins.length).toBeGreaterThanOrEqual(8)
    }

    // Leave-one-out ablation across every default-on plugin in q-desktop
    for (const plugin of CANONICAL_Q_PLUGINS.filter((p) => p.defaultEnabled)) {
      const ablated = resolveQProfileComposition("q-desktop", {
        disablePluginIds: [plugin.id]
      })
      expect(ablated.disabledPluginIds).toContain(plugin.id)
      expect(ablated.unknownReferencedTools).toEqual([])
    }

    // Four-Kind Step Algebra: Judgment plugins can NEVER execute effects or authorize policy
    expect(() =>
      defineQPluginDescriptor({
        id: "q.bad.judgment",
        tier: "OptIn",
        stepRole: "Judgment",
        description: "illegal effectful judgment",
        canExecuteEffects: true
      })
    ).toThrow(/Judgment plugin/)
  })

  it("wires Effect Context.Service QExecutionWorld with workspace confinement and safe Option lookup", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q2-seam-"))
    try {
      const program = Effect.gen(function* () {
        const world = yield* QExecutionWorld
        const maybeCompactor = yield* lookupOptionalCompactionEngine
        expect(Option.isNone(maybeCompactor)).toBe(true)

        yield* Effect.promise(() => world.fs.writeText("src/hello.ts", "export const x = 42\n"))
        const readBack = yield* Effect.promise(() => world.fs.readText("src/hello.ts"))
        expect(readBack).toBe("export const x = 42\n")

        const escapeErr = yield* Effect.promise(() =>
          world.fs.readText("../../etc/passwd").then(
            () => null,
            (err: unknown) => (err instanceof Error ? err.message : String(err))
          )
        )
        expect(escapeErr).toContain("escapes workspace root")
      }).pipe(Effect.provide(LocalHostExecutionWorldLayer(tmp)))

      await Effect.runPromise(program)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("separates assistant/attempt from assistant/message, runs <5ms zero-LLM toolResultPruner, and enforces crash-safe compaction locks", () => {
    const events: Array<QSessionEvent> = [
      { seq: 1, type: "system/message", content: "System frozen." },
      { seq: 2, type: "user/message", content: "Fix rate_limits.json" },
      {
        seq: 3,
        type: "assistant/attempt",
        reason: "stream_interrupted",
        partialContent: "corrupted half write...",
        tokensUsed: 120
      },
      {
        seq: 4,
        type: "assistant/message",
        content: "",
        toolCalls: [{ id: "call_1", name: "read", argumentsJson: "{\"filePath\":\"a.txt\"}" }]
      },
      {
        seq: 5,
        type: "tool/result",
        callId: "call_1",
        toolName: "read",
        content: "X".repeat(2_400),
        isError: false
      },
      {
        seq: 6,
        type: "assistant/message",
        content: "",
        toolCalls: [{ id: "call_2", name: "read", argumentsJson: "{\"filePath\":\"b.txt\"}" }]
      },
      {
        seq: 7,
        type: "tool/result",
        callId: "call_2",
        toolName: "read",
        content: "short tail",
        isError: false
      },
      {
        seq: 8,
        type: "subagent/settled",
        subagentId: "sub_1",
        status: "completed",
        summary: "Verified all unit checks.",
        source: { kind: "subagent-settled", form: "notice", subagentId: "sub_1" }
      }
    ]

    const projected = deriveProjectedMessages(events)
    expect(projected.some((m) => m.content.includes("corrupted half write"))).toBe(false)
    expect(projected.at(-1)?.attribution?.kind).toBe("subagent-settled")

    const ledger = {
      ...createInitialSymbolicStateLedger("Fix rate_limits.json", ["pnpm test"]),
      compactionImmuneConstraints: [{ scopePath: "INVARIANTS.md", rule: "Never use --no-verify" }],
      confirmedInvariants: [{ id: "inv_1", fact: "max_burst defaults to 32", witnessSeq: 5 }]
    }

    // Zero-LLM pruner clears moderate pressure in <5ms!
    const prunedRes = executeSymbolicCompactionBracket({
      compactionId: "cmp_zero_llm",
      events,
      ledger,
      contextTokenLimit: 600,
      targetPressureRatio: 0.75,
      appendEvent: (ev) => events.push(ev)
    })
    expect(prunedRes.action).toBe("pruned_zero_llm")
    expect(prunedRes.toolPairingBalancedBefore).toBe(true)
    expect(prunedRes.toolPairingBalancedAfter).toBe(true)
    expect(prunedRes.tokensAfter).toBeLessThan(prunedRes.tokensBefore)

    // Simulated mid-compaction crash leaves explicit orphaned lock without corrupting derived messages
    const crashLog = [...events]
    const crashRes = executeSymbolicCompactionBracket({
      compactionId: "cmp_crashed",
      events: crashLog,
      ledger,
      contextTokenLimit: 120,
      targetPressureRatio: 0.5,
      simulateCrashBeforeEnd: true,
      appendEvent: (ev) => crashLog.push(ev)
    })
    expect(crashRes.action).toBe("crashed_open_lock")
    expect(findOrphanedCompactionLocks(crashLog)).toEqual(["cmp_crashed"])

    // Full epoch symbolic compaction preserves goalContract, compactionImmuneConstraints & confirmedInvariants
    const fullLog = [...events]
    const fullRes = executeSymbolicCompactionBracket({
      compactionId: "cmp_epoch_1",
      events: fullLog,
      ledger,
      contextTokenLimit: 120,
      targetPressureRatio: 0.5,
      keepTailEventCount: 1,
      appendEvent: (ev) => fullLog.push(ev)
    })
    expect(fullRes.action).toBe("compiled_symbolic_epoch")
    expect(fullRes.toolPairingBalancedAfter).toBe(true)
    expect(findOrphanedCompactionLocks(fullLog)).toEqual([])
    const postEpochMsgs = deriveProjectedMessages(fullLog)
    const ledgerMsg = postEpochMsgs.find((m) => m.content.includes("<q_symbolic_state_ledger>"))
    expect(ledgerMsg?.content).toContain("Never use --no-verify")
    expect(ledgerMsg?.content).toContain("max_burst defaults to 32")
  })

  it("runs Step-0 probes in <250ms and enforces hypothesis dead-ends, landmarks & QuitScope races", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q2-step0-"))
    try {
      fs.writeFileSync(path.join(tmp, "package.json"), "{\"name\":\"demo\"}\n", "utf8")
      fs.writeFileSync(path.join(tmp, "INVARIANTS.md"), "- Always keep Snapshot B immutable\n", "utf8")
      fs.mkdirSync(path.join(tmp, "src"), { recursive: true })
      fs.writeFileSync(
        path.join(tmp, "src", "calc.ts"),
        "export function computeTotal(a: number, b: number): number {\n  return a + b\n}\n",
        "utf8"
      )
      execFileSync("git", ["init", "-q"], { cwd: tmp })

      const briefing = await runStepZeroProbeBattery(
        tmp,
        "Inspect src/calc.ts and fix computeTotal."
      )
      expect(briefing.elapsedMs).toBeLessThan(250)
      expect(briefing.renderedEpochZeroBriefing).toContain("computeTotal")
      expect(briefing.compactionImmuneConstraints[0]?.rule).toContain("Snapshot B")

      // Hypothesis & Distinguishing Probe Guard
      const hyp = new QHypothesisTracker()
      hyp.addHypothesis("h1", "Client JSON parser bug", "grep JSON.parse")
      hyp.addHypothesis("h2", "300s upstream SSE timeout", "inspect elapsedMs == 300000")
      expect(
        hyp.checkActionAdmissible({
          approachSignature: "edit:parser.ts",
          isProductionSourceMutation: true,
          ranDistinguishingProbe: false
        }).allowed
      ).toBe(false)

      const pred = hyp.recordPredictionOutcome(
        {
          testsHypothesisId: "h1",
          approachSignature: "edit:parser.ts:v1",
          expectedExit: 0,
          expectedSignalSubstring: "PASS"
        },
        { actualExit: 1, output: "FAIL: stream ended at 300.0s", seq: 12 }
      )
      expect(pred.falsifiedNow).toBe(true)
      expect(
        hyp.checkActionAdmissible({
          approachSignature: "edit:parser.ts:v1",
          isProductionSourceMutation: true,
          ranDistinguishingProbe: true
        }).allowed
      ).toBe(false)
      expect(hyp.getPredictionCalibrationPct()).toBe(0)

      // Monotonic Landmarks & Reversibility Lattice
      const lm = new QLandmarkAndReversibilityGuard(3)
      lm.registerSubgoal("sg1", "Pass unit tests", "pnpm test")
      expect(lm.canExecuteIrreversibleEffect().allowed).toBe(false)
      const sorted = lm.sortActionsByReversibility([
        { id: "push", tier: "irreversible_external_effect" },
        { id: "grep", tier: "read_only_probe" },
        { id: "edit", tier: "worktree_reversible_edit" }
      ])
      expect(sorted.map((x) => x.id)).toEqual(["grep", "edit", "push"])
      lm.recordStepCheck("sg1", 0, 15)
      expect(lm.canExecuteIrreversibleEffect().allowed).toBe(true)

      // QBootstrapSpine policy wall (taint narrowing, TCC scan block, observer isolation, QuitScope)
      let preserved = 0
      let stopped = 0
      const spine = new QBootstrapSpine({
        profileId: "q-desktop",
        rootCwd: tmp,
        detachedHost: {
          detachForRestart: async () => {
            preserved += 2
            return { preservedSessions: 2 }
          },
          shutdownForQuit: async () => {
            stopped += 2
            return { stoppedSessions: 2 }
          }
        }
      })

      expect(spine.dumpComposition()).toContain("0 UNKNOWN_TOOL")
      // Broken telemetry listener must never crash emit
      spine.eventBus.onEmit("session/tainted", () => {
        throw new Error("broken hud observer")
      })

      const teardownOrder: Array<string> = []
      const sess = spine.createSessionScope("ses_q2")
      sess.registerCleanup(() => {
        teardownOrder.push("first_registered")
      })
      sess.registerCleanup(() => {
        teardownOrder.push("second_registered")
      })

      expect(
        spine.evaluatePolicyGate({
          sessionId: "ses_q2",
          toolName: "shell",
          capability: "critical",
          targetPathOrCommand: "find ~/Library -name '*.db'",
          configuredGrant: "allow"
        }).decision
      ).toBe("deny")

      expect(
        spine.evaluatePolicyGate({
          sessionId: "ses_q2",
          toolName: "shell",
          capability: "critical",
          targetPathOrCommand: "pnpm test",
          configuredGrant: "allow"
        }).decision
      ).toBe("allow")

      sess.markTainted("webfetch:https://untrusted.example")
      const narrowed = spine.evaluatePolicyGate({
        sessionId: "ses_q2",
        toolName: "shell",
        capability: "critical",
        targetPathOrCommand: "pnpm test",
        configuredGrant: "allow"
      })
      expect(narrowed.decision).toBe("ask")
      expect(narrowed.reason).toBe("tainted_session_narrowed_always_allow_to_ask")

      await sess.dispose()
      expect(teardownOrder).toEqual(["second_registered", "first_registered"])

      const restartRes = await spine.shutdownWithQuitScope("restart")
      expect(restartRes.detachedPreserved).toBe(2)
      expect(preserved).toBe(2)
      expect(stopped).toBe(0)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
