import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  NO_TOOL_INTENT_MAX_NUDGES_PER_TURN,
  NO_TOOL_INTENT_NUDGE_DIRECTIVE,
  ZeratulTurnController,
  ZeratulWorkingMemory,
  canonicalizeZeratulProbeSignature,
  compileZeratulRoundContext,
  detectIncompleteActionAnnouncement,
  detectStreamDecodeRepetitionLoop,
  isPostEditTestOrTypecheckCommand,
  isWorkspaceMutationGoal
} from "../index.ts"
import { userPromptRequestsDirectAction } from "../../turn/turnHelpers.ts"

describe("Zeratul Controller RealRepo-12 Failure-Mode Gates", () => {
  describe("Gate 1: Trailing-colon / no-tool intent auto-nudge", () => {
    it("rejects premature trailing-colon action announcements up to 2 nudges/turn, then allows stop", async () => {
      const mem = new ZeratulWorkingMemory(
        "Inspect packages/shared/src/example.ts and report the exported constants."
      )
      const ctrl = new ZeratulTurnController({
        sessionId: "ses-gate1",
        turnId: "turn-1",
        turnNumber: 1,
        prompt: "Inspect packages/shared/src/example.ts and report the exported constants.",
        memory: mem
      })

      const stubReply =
        "I still need the exact exported values — the prior grep output was truncated before that line. Reading the definition range directly:"
      expect(detectIncompleteActionAnnouncement(stubReply)).toBe(true)

      const v1 = await Effect.runPromise(
        ctrl.checkStopCompletionEffect({ assistantText: stubReply, roundIndex: 2, maxRounds: 10 })
      )
      expect(v1.allowStop).toBe(false)
      expect(v1.label).toBe("REJECT_NO_TOOL_INTENT")
      expect(v1.directive).toBe(NO_TOOL_INTENT_NUDGE_DIRECTIVE)

      const v2 = await Effect.runPromise(
        ctrl.checkStopCompletionEffect({
          assistantText: "Let me check lines 40-80 of that file now.",
          roundIndex: 3,
          maxRounds: 10
        })
      )
      expect(v2.allowStop).toBe(false)
      expect(v2.label).toBe("REJECT_NO_TOOL_INTENT")
      expect(ctrl.getNoToolIntentNudges()).toBe(NO_TOOL_INTENT_MAX_NUDGES_PER_TURN)

      // 3rd attempt must NOT trigger another no-tool intent nudge (strict cap = 2/turn)
      const v3 = await Effect.runPromise(
        ctrl.checkStopCompletionEffect({ assistantText: stubReply, roundIndex: 4, maxRounds: 10 })
      )
      expect(v3.label).not.toBe("REJECT_NO_TOOL_INTENT")
      expect(ctrl.getNoToolIntentNudges()).toBe(2)

      const frame = ctrl.finalizeTurn({ roundsExecuted: 5 })
      expect(frame.noToolIntentNudges).toBe(2)
    })

    it("never false-positives on complete final answers, tables, or fenced code blocks", () => {
      expect(
        detectIncompleteActionAnnouncement(
          "Findings:\n\n| Item | Value |\n| --- | --- |\n| Tables | 63 |\n| Hooks | 0 |\n\nDone."
        )
      ).toBe(false)
      expect(
        detectIncompleteActionAnnouncement(
          "Summary:\n```ts\nexport const x = 42\n```"
        )
      ).toBe(false)
      expect(detectIncompleteActionAnnouncement("The exact integer result is 508.")).toBe(false)
    })

    propTest(
      "flags arbitrary leading action announcements ending with ':'",
      property(
        gen.tuple(
          gen.oneOf(
            gen.constant("Reading"),
            gen.constant("Inspecting"),
            gen.constant("Checking"),
            gen.constant("Let me inspect"),
            gen.constant("Next I will check")
          ),
          gen.string({ minLength: 3, maxLength: 32 })
        ),
        ([verb, target]) => {
          const cleanTarget = target.replace(/[`\r\n]/g, "a").trim() || "src/index.ts"
          const text = `${verb} ${cleanTarget}:`
          expect(detectIncompleteActionAnnouncement(text)).toBe(true)
        }
      )
    )
  })

  describe("Gate 2: Hard canonical duplicate-probe short-circuit", () => {
    it("blocks identical probes across key orderings/aliases & rounds, tracks telemetry, and resets after an edit", async () => {
      const mem = new ZeratulWorkingMemory("Audit src/policy.ts and fix any mount regression.")
      const ctrl = new ZeratulTurnController({
        sessionId: "ses-gate2",
        turnId: "turn-1",
        turnNumber: 1,
        prompt: "Audit src/policy.ts and fix any mount regression.",
        memory: mem
      })

      // First grep executes cleanly
      const rawGrep1 = JSON.stringify({ pattern: "MOUNT_RO", path: "./src/policy.ts" })
      expect(ctrl.checkDuplicateProbe("grep", rawGrep1).blocked).toBe(false)
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "grep",
            rawArgs: rawGrep1,
            ok: true,
            output: "src/policy.ts:42: export const MOUNT_RO = 1",
            preview: "1 match"
          }
        ])
      )

      // Equivalent grep with reordered keys & normalized path MUST be short-circuited
      const rawGrep2 = JSON.stringify({ path: "src/policy.ts", pattern: "MOUNT_RO" })
      const blocked = ctrl.checkDuplicateProbe("grep", rawGrep2)
      expect(blocked.blocked).toBe(true)
      if (blocked.blocked) {
        expect(blocked.priorRound).toBe(1)
        expect(blocked.message).toContain("[DUPLICATE_PROBE_BLOCKED]")
        expect(blocked.message).toContain("round #1")
        expect(blocked.message).toContain("MOUNT_RO")
      }
      expect(ctrl.getDuplicateProbesBlockedThisTurn()).toBe(1)

      // Equivalent read with aliased keys (filePath vs path, offset/limit vs startLine/endLine)
      const read1 = JSON.stringify({ filePath: "./src/policy.ts", offset: 10, limit: 21 })
      const read2 = JSON.stringify({ path: "src/policy.ts", startLine: 10, endLine: 30 })
      expect(canonicalizeZeratulProbeSignature("read", read1)?.signature).toBe(
        canonicalizeZeratulProbeSignature("read_file", read2)?.signature
      )

      // Once a real file edit increments editEpoch, re-running the same grep MUST be allowed!
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "edit",
            rawArgs: JSON.stringify({ path: "src/policy.ts" }),
            ok: true,
            output: "edited src/policy.ts",
            preview: "edited"
          }
        ])
      )
      expect(ctrl.checkDuplicateProbe("grep", rawGrep2).blocked).toBe(false)

      const frame = ctrl.finalizeTurn({ roundsExecuted: 2 })
      expect(frame.duplicateProbesBlocked).toBe(1)
    })

    propTest(
      "canonicalizes identical grep queries identically regardless of leading './' or key order",
      property(
        gen.tuple(
          gen.string({ minLength: 1, maxLength: 24 }),
          gen.string({ minLength: 1, maxLength: 24 })
        ),
        ([rawPat, rawDir]) => {
          const pat = rawPat.replace(/\s+/g, " ").trim()
          const dir = rawDir.replace(/[\s/\\]+/g, "").trim()
          if (!pat || !dir) return
          const a = canonicalizeZeratulProbeSignature(
            "grep",
            JSON.stringify({ pattern: pat, path: `./${dir}/` })
          )
          const b = canonicalizeZeratulProbeSignature(
            "rg",
            JSON.stringify({ path: dir, pattern: pat })
          )
          expect(a?.signature).toBe(b?.signature)
        }
      )
    )
  })

  describe("Gate 3: Post-verification [VERIFIED_GREEN] wrap-up banner", () => {
    it("injects [VERIFIED_GREEN] immediately after a post-edit test/typecheck exits 0 and clears on subsequent edit or failure", async () => {
      expect(isPostEditTestOrTypecheckCommand("pnpm --dir packages/agent exec vitest run src/a.test.ts")).toBe(true)
      expect(isPostEditTestOrTypecheckCommand("./vendor/coax/coax/bin/coax test runtime/a.coax")).toBe(true)
      expect(isPostEditTestOrTypecheckCommand("tsc --noEmit")).toBe(true)
      expect(isPostEditTestOrTypecheckCommand("cargo test --workspace")).toBe(true)
      expect(isPostEditTestOrTypecheckCommand("pytest -q")).toBe(true)
      expect(isPostEditTestOrTypecheckCommand("vitest run || true")).toBe(false)

      const mem = new ZeratulWorkingMemory(
        "Fix the regression in src/policy.ts and verify vitest passes."
      )
      const ctrl = new ZeratulTurnController({
        sessionId: "ses-gate3",
        turnId: "turn-1",
        turnNumber: 1,
        prompt: "Fix the regression in src/policy.ts and verify vitest passes.",
        memory: mem
      })

      // Pre-edit passing vitest must NOT trigger [VERIFIED_GREEN]
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "bash",
            rawArgs: JSON.stringify({ command: "pnpm exec vitest run src/policy.test.ts" }),
            ok: true,
            output: "1 passed",
            preview: "exit 0"
          }
        ])
      )
      expect(mem.isVerifiedGreen()).toBe(false)

      // Apply an edit -> editEpoch increments -> still unverified
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "edit",
            rawArgs: JSON.stringify({ path: "src/policy.ts" }),
            ok: true,
            output: "edited src/policy.ts",
            preview: "edited"
          }
        ])
      )
      expect(mem.isVerifiedGreen()).toBe(false)

      // Post-edit vitest exits 0 cleanly -> [VERIFIED_GREEN] activates IMMEDIATELY!
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "bash",
            rawArgs: JSON.stringify({ command: "pnpm exec vitest run src/policy.test.ts" }),
            ok: true,
            output: "5 passed",
            preview: "exit 0"
          }
        ])
      )
      expect(mem.isVerifiedGreen()).toBe(true)

      const compiled = compileZeratulRoundContext({
        memory: mem,
        route: "THINK_LOCAL",
        roundIndex: 3,
        maxCraftedTokens: 4_000
      })
      const fullPrompt = compiled.messages.map((m) => m.content).join("\n")
      expect(fullPrompt).toContain("[VERIFIED_GREEN]")
      expect(fullPrompt).toContain("Stop exploring and emit your concise verified final summary immediately")

      // If another edit happens later, [VERIFIED_GREEN] MUST immediately clear
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "edit",
            rawArgs: JSON.stringify({ path: "src/policy.ts" }),
            ok: true,
            output: "edited again",
            preview: "edited"
          }
        ])
      )
      expect(mem.isVerifiedGreen()).toBe(false)
    })
  })

  describe("Gate 4: Task-neutral audit & long-file continuation refinements", () => {
    it("normalizes cd-prefixed read-only bash probes and strips 2>/dev/null so duplicate shell loops are blocked", async () => {
      const mem = new ZeratulWorkingMemory("Audit src/runtime.ts and report exact symbol counts.")
      const ctrl = new ZeratulTurnController({
        sessionId: "ses-gate4-bash",
        turnId: "turn-1",
        turnNumber: 1,
        prompt: "Audit src/runtime.ts and report exact symbol counts.",
        memory: mem
      })

      const cmd1 = JSON.stringify({ command: "cd /tmp/wt-1 && rg -n 'export const' src/ 2>/dev/null" })
      const cmd2 = JSON.stringify({ command: "rg -n 'export const' src/" })
      const sig1 = canonicalizeZeratulProbeSignature("bash", cmd1)
      const sig2 = canonicalizeZeratulProbeSignature("bash", cmd2)
      expect(sig1?.signature).toBeDefined()
      expect(sig1?.signature).toBe(sig2?.signature)

      expect(ctrl.checkDuplicateProbe("bash", cmd1).blocked).toBe(false)
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "bash",
            rawArgs: cmd1,
            ok: true,
            output: "src/a.ts:1: export const A = 1",
            preview: "1 line"
          }
        ])
      )
      const blocked = ctrl.checkDuplicateProbe("bash", cmd2)
      expect(blocked.blocked).toBe(true)
    })

    propTest(
      "cd <any-dir> && <read-only cmd> canonicalizes identically to bare <read-only cmd>",
      property(
        gen.tuple(
          gen.oneOf(
            gen.constant("/tmp/worktree-a"),
            gen.constant("apps/service"),
            gen.constant("packages/core")
          ),
          gen.oneOf(
            gen.constant("rg -n foo src/"),
            gen.constant("ls -la src/"),
            gen.constant("git -C . status --short")
          )
        ),
        ([dir, cmd]) => {
          const withCd = canonicalizeZeratulProbeSignature("bash", JSON.stringify({ command: `cd ${dir} && ${cmd} 2>/dev/null` }))
          const bare = canonicalizeZeratulProbeSignature("bash", JSON.stringify({ command: cmd }))
          expect(withCd?.signature).toBe(bare?.signature)
          expect(withCd?.signature).toBeDefined()
        }
      )
    )

    it("provides an explicit offset continuation hint when a blocked read only covered part of a longer file", async () => {
      const mem = new ZeratulWorkingMemory("Fix boundary bug in src/policy.coax and run coax test.")
      const lines = Array.from({ length: 360 }, (_, i) => `line_${i + 1} :: () -> int { return ${i}; }`).join("\n")
      mem.recall("src/policy.coax", 1, 160, lines)
      mem.recordExecutedProbe("read", JSON.stringify({ path: "src/policy.coax" }), 1, "lines 1..160")

      const blocked = mem.checkDuplicateProbe("read", JSON.stringify({ path: "src/policy.coax" }))
      expect(blocked.blocked).toBe(true)
      if (blocked.blocked) {
        expect(blocked.message).toContain("has 360 lines")
        expect(blocked.message).toContain("offset: 161")
      }
    })

    it("catches multi-sentence repeated self-talk intent loops even past 520 chars or mid-word truncation", () => {
      const loopReply =
        "The failing assertion is validate_budgets(0, 1, 0, 1) == Status.ok at line 385. " +
        "Let me inspect the implementation to find the boundary bug. " +
        "Let me read the relevant section of the source file. " +
        "Let me look at the implementation. Let me read the implementation d"
      expect(detectIncompleteActionAnnouncement(loopReply)).toBe(true)
    })

    it("emits SYNTHESIS CUE after 4 read-only rounds with >= 2 cached files on pure audit goals", () => {
      const mem = new ZeratulWorkingMemory("Audit src/a.ts and src/b.ts and report exact counts.")
      mem.recall("src/a.ts", 1, 40, "export const A = 1\n".repeat(40))
      mem.recall("src/b.ts", 1, 40, "export const B = 2\n".repeat(40))
      for (let r = 1; r <= 4; r++) {
        mem.noteRoundCompleted([{ name: "read", ok: true, summary: `slice ${r}`, readOnly: true }])
      }
      const compiled = compileZeratulRoundContext({
        memory: mem,
        route: "THINK_LOCAL",
        roundIndex: 4,
        maxCraftedTokens: 4_000
      })
      const fullPrompt = compiled.messages.map((m) => m.content).join("\n")
      expect(fullPrompt).toContain("SYNTHESIS CUE")
      expect(fullPrompt).toContain("including `0` for empty searches")
    })

    it("detects 3+ consecutive identical sentence decode repetition loops without false-positiving on code or tables", () => {
      const stuck =
        "I'll inspect the test block first. " +
        "Let me read the test section. Let me read the test section. Let me read the test section. Let me read"
      expect(detectStreamDecodeRepetitionLoop(stuck)).toBe(true)
      // Only 2 repetitions must not trigger
      expect(
        detectStreamDecodeRepetitionLoop("Let me read the test section. Let me read the test section.")
      ).toBe(false)
      // Open fenced code block must never trigger
      expect(
        detectStreamDecodeRepetitionLoop(
          "```ts\nconst a = 1; // Let me read the test section.\n// Let me read the test section.\n// Let me read the test section."
        )
      ).toBe(false)
      // Markdown tables must never trigger
      expect(
        detectStreamDecodeRepetitionLoop(
          "| Item | Status |\n| --- | --- |\n| Check A | Pass. |\n| Check A | Pass. |\n| Check A | Pass. |"
        )
      ).toBe(false)
    })

    propTest(
      "detects any 3x consecutive repeated prose sentence of 16-80 chars",
      property(
        gen.oneOf(
          gen.constant("Let me inspect the implementation file now."),
          gen.constant("Let me check the test assertions carefully."),
          gen.constant("I will read the next lines of the module.")
        ),
        (sentence) => {
          expect(detectStreamDecodeRepetitionLoop(`${sentence} ${sentence} ${sentence}`)).toBe(true)
          expect(detectStreamDecodeRepetitionLoop(`${sentence} ${sentence}`)).toBe(false)
        }
      )
    )

    it("does not misclassify read-only audit prompts mentioning build.sh or rename identifiers as mutation goals", () => {
      const auditPrompt =
        "Audit `src/policy.ts` and `apps/desktop/build.sh` using native tools. Report: (1) default mount mode, (2) rename chain hop limit (`maxHops`), and (3) what `apps/desktop/build.sh` enforces."
      expect(isWorkspaceMutationGoal({ goalPrompt: auditPrompt })).toBe(false)
      expect(userPromptRequestsDirectAction(auditPrompt)).toBe(false)

      const fixPrompt =
        "Fix the regression in `src/policy.ts` and verify `pnpm exec vitest run src/policy.test.ts` passes."
      expect(isWorkspaceMutationGoal({ goalPrompt: fixPrompt })).toBe(true)
      expect(userPromptRequestsDirectAction(fixPrompt)).toBe(true)
    })
  })
})
