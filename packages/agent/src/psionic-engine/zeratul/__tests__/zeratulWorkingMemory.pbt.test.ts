/**
 * Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) for Zeratul v0 Working Memory &
 * Crafted Context Compiler (`packages/agent/src/psionic-engine/zeratul/`):
 *
 * 1. Idempotent `recall(path, a, b)` on unchanged SHA-256 content + sorted disjoint range
 *    coalescing + automatic SHA-256 invalidation when file content mutates.
 * 2. Strictly monotonic `editEpoch` & `verifyEpoch` + masked-exit invariant (`|| true`, `; :`,
 *    `; exit 0`) NEVER clearing `hasUnverifiedEdits()`.
 * 3. Zero unbounded context growth across arbitrary multi-round sequences (`1..35` rounds) of
 *    verbose file slices, `Flag-Sec` findings, and diagnostics (`craftedContextTokens < 4K`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { extractBashWrittenTargetsForFlagSec } from "../controller.ts"
import { bashTool } from "../../../tools/workspace/bashTool.ts"
import { formatHashline } from "../../../tools/workspace/hashline.ts"
import type { ChatMessage } from "../../providers/index.ts"
import {
  DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS,
  HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
  MAX_ROUTE_ENVELOPE_CHARS,
  MAX_ROUTE_GOAL_CHARS,
  MAX_ROUTE_STATE_CHARS,
  MAX_VERIFY_PRUNED_STDOUT_CHARS,
  ON_DEMAND_PLUGIN_TOOL_NAME,
  ZERATUL_BARE_PLUGIN_DISCOVERY_DIRECTIVE,
  ZERATUL_BARE_SYSTEM_DIRECTIVE,
  selectToolsForZeratulPhase,
  ZeratulTurnController,
  classifyDayToDayEscalationTarget,
  ZeratulWorkingMemory,
  compileZeratulRoundContext,
  detectMaskedVerificationCommand,
  discoverWorkspaceCandidateSkeletons,
  formatCompactRouteEnvelope,
  formatVerifyPrunedStdoutSnippet,
  isBlindGrepBashCommand,
  isComprehensiveSelftestCommand,
  isEnvironmentOrScratchPrepBash,
  isHomogeneousBinaryOrDataAssetPath,
  isReadOnlyBashCommand,
  isVerificationShellCommand,
  pruneToolOutputWithRlmEffect,
  resolveMountedCartridgeId,
  stripRouteGoalBoilerplate,
  verifyTurnCompletionEffect,
  type ZeratulRouteTier
} from "../index.ts"

const lineContentGen = gen
  .array(gen.string({ minLength: 1, maxLength: 80 }), { minLength: 4, maxLength: 64 })
  .map((lines) => lines.map((l, idx) => `const v_${idx} = ${JSON.stringify(l.replace(/\r|\n/g, " "))}`))

const sliceBoundsGen = gen.tuple(
  gen.int({ min: 1, max: 70 }),
  gen.int({ min: 1, max: 70 })
)

type EpochAction =
  | { readonly kind: "edit"; readonly fileIdx: number; readonly lines: number }
  | { readonly kind: "verify_clean"; readonly cmd: string }
  | { readonly kind: "verify_fail"; readonly exitCode: number }
  | { readonly kind: "verify_masked"; readonly suffix: "|| true" | "|| :" | "; true" | "; :" | "; exit 0" }

const epochActionGen = gen.oneOf(
  gen
    .record({
      fileIdx: gen.int({ min: 1, max: 4 }),
      lines: gen.int({ min: 1, max: 30 })
    })
    .map((r): EpochAction => ({ kind: "edit", fileIdx: r.fileIdx, lines: r.lines })),
  gen
    .constantFrom("pnpm test", "vitest run", "tsc --noEmit")
    .map((cmd): EpochAction => ({ kind: "verify_clean", cmd })),
  gen
    .int({ min: 1, max: 127 })
    .map((exitCode): EpochAction => ({ kind: "verify_fail", exitCode })),
  gen
    .constantFrom<"|| true" | "|| :" | "; true" | "; :" | "; exit 0">(
      "|| true",
      "|| :",
      "; true",
      "; :",
      "; exit 0"
    )
    .map((suffix): EpochAction => ({ kind: "verify_masked", suffix }))
)

const routeTierGen = gen.constantFrom<ZeratulRouteTier>(
  "FAST_LOCAL",
  "THINK_LOCAL",
  "DEEP_FRONTIER"
)

describe("Zeratul v0 Working Memory & Crafted Context Property Invariants", () => {
  propTest(
    "recall(path, a, b) is idempotent on unchanged SHA-256, coalesces contiguous/overlapping ranges, and invalidates on content mutation",
    property(
      lineContentGen,
      gen.array(sliceBoundsGen, { minLength: 1, maxLength: 10 }),
      gen.string({ minLength: 3, maxLength: 40 }),
      (lines, rawSlices, mutationSuffix, cx) => {
        const memory = new ZeratulWorkingMemory("Fix bug in src/target.ts and run pnpm test")
        const originalContent = lines.join("\n")

        let lastSha = ""
        for (const [rawA, rawB] of rawSlices) {
          const a = Math.min(rawA, rawB)
          const b = Math.max(rawA, rawB)
          const first = memory.recall("src/target.ts", a, b, originalContent)
          lastSha = first.sha256
          expect(first.invalidated).toBe(false)
          expect(first.totalLines).toBe(lines.length)
          expect(first.startLine).toBeGreaterThanOrEqual(1)
          expect(first.endLine).toBeGreaterThanOrEqual(first.startLine)
          expect(first.endLine).toBeLessThanOrEqual(lines.length)

          // Re-recalling any sub-slice inside [first.startLine, first.endLine] MUST be idempotent
          const mid = Math.floor((first.startLine + first.endLine) / 2)
          const repeatWithContent = memory.recall("src/target.ts", first.startLine, mid, originalContent)
          expect(repeatWithContent.alreadyInWorkingMemory).toBe(true)
          expect(repeatWithContent.invalidated).toBe(false)
          expect(repeatWithContent.sha256).toBe(lastSha)

          const cachedBeforeRepeat = memory.getFileCacheEntry("src/target.ts")!
          const rangeCountBefore = cachedBeforeRepeat.slicesRead.length

          const repeatCachedOnly = memory.recall("src/target.ts", mid, first.endLine)
          expect(repeatCachedOnly.alreadyInWorkingMemory).toBe(true)
          expect(repeatCachedOnly.invalidated).toBe(false)

          const cachedAfterRepeat = memory.getFileCacheEntry("src/target.ts")!
          expect(cachedAfterRepeat.slicesRead.length).toBe(rangeCountBefore)

          // Verify coalesced ranges are strictly sorted, non-overlapping, and non-adjacent
          for (let i = 0; i < cachedAfterRepeat.slicesRead.length; i += 1) {
            const cur = cachedAfterRepeat.slicesRead[i]!
            expect(cur.startLine).toBeLessThanOrEqual(cur.endLine)
            if (i > 0) {
              const prev = cachedAfterRepeat.slicesRead[i - 1]!
              expect(cur.startLine).toBeGreaterThan(prev.endLine + 1)
            }
          }
        }

        // Mutating file content MUST change SHA-256, set invalidated: true, and drop stale ranges
        const cleanSuffix = mutationSuffix.replace(/\r|\n/g, "_")
        const mutatedContent = `${originalContent}\nexport const mutated = "${cleanSuffix}"`
        const afterMutation = memory.recall("src/target.ts", 1, 2, mutatedContent)
        cx.collect(rawSlices.length > 4 ? "many-slices" : "few-slices")
        expect(afterMutation.invalidated).toBe(true)
        expect(afterMutation.alreadyInWorkingMemory).toBe(false)
        expect(afterMutation.sha256).not.toBe(lastSha)
        expect(memory.getFileCacheEntry("src/target.ts")?.slicesRead).toEqual([
          { startLine: 1, endLine: 2 }
        ])
      }
    )
  )

  propTest(
    "editEpoch and verifyEpoch are strictly monotonic and masked exit codes never clear unverified edits",
    property(gen.array(epochActionGen, { minLength: 1, maxLength: 30 }), (actions, cx) => {
      const memory = new ZeratulWorkingMemory("Implement feature and run tests")
      let prevEditEpoch = 0
      let prevVerifyEpoch = 0
      let expectedUnverified = false

      for (const act of actions) {
        if (act.kind === "edit") {
          const rec = memory.recordEdit({
            path: `src/mod_${act.fileIdx}.ts`,
            toolName: "edit",
            addedLines: act.lines,
            removedLines: 1,
            diffSummary: `Updated ${act.lines} lines`,
            diffExcerpt: `+export const x = ${act.lines}`
          })
          expect(rec.epoch).toBe(prevEditEpoch + 1)
          expect(memory.getEditEpoch()).toBe(prevEditEpoch + 1)
          expect(memory.getVerifyEpoch()).toBe(prevVerifyEpoch)
          prevEditEpoch = rec.epoch
          expectedUnverified = true
          expect(memory.hasUnverifiedEdits()).toBe(true)
        } else if (act.kind === "verify_clean") {
          expect(detectMaskedVerificationCommand(act.cmd)).toBe(false)
          const rec = memory.recordVerification({
            command: act.cmd,
            exitCode: 0,
            prunedOutput: "PASS all suites",
            rawLineCount: 10,
            keptLineCount: 2
          })
          expect(rec.epoch).toBe(prevVerifyEpoch + 1)
          expect(rec.passed).toBe(true)
          expect(rec.maskedFailure).toBe(false)
          prevVerifyEpoch = rec.epoch
          expectedUnverified = false
          expect(memory.hasUnverifiedEdits()).toBe(false)
        } else if (act.kind === "verify_fail") {
          const rec = memory.recordVerification({
            command: "vitest run",
            exitCode: act.exitCode,
            prunedOutput: "FAIL assertion error",
            rawLineCount: 25,
            keptLineCount: 5
          })
          expect(rec.epoch).toBe(prevVerifyEpoch + 1)
          expect(rec.passed).toBe(false)
          prevVerifyEpoch = rec.epoch
          expect(memory.hasUnverifiedEdits()).toBe(expectedUnverified)
        } else {
          const maskedCmd = `vitest run ${act.suffix}`
          expect(detectMaskedVerificationCommand(maskedCmd)).toBe(true)
          const rec = memory.recordVerification({
            command: maskedCmd,
            exitCode: 0,
            prunedOutput: "masked exit 0",
            rawLineCount: 12,
            keptLineCount: 3
          })
          expect(rec.epoch).toBe(prevVerifyEpoch + 1)
          expect(rec.maskedFailure).toBe(true)
          expect(rec.passed).toBe(false)
          prevVerifyEpoch = rec.epoch
          // Masked exit 0 MUST NEVER clear unverified edits!
          expect(memory.hasUnverifiedEdits()).toBe(expectedUnverified)
        }
      }
      cx.collect(expectedUnverified ? "ended-unverified" : "ended-verified")
    })
  )

  propTest(
    "compileZeratulRoundContext enforces zero unbounded context growth (< 4K tokens) across 1..35 noisy rounds",
    property(
      gen.int({ min: 1, max: 35 }),
      gen.int({ min: 1_200, max: HARD_CEILING_CRAFTED_CONTEXT_TOKENS }),
      routeTierGen,
      gen.int({ min: 40, max: 220 }),
      (rounds, maxBudget, route, linesPerFile, cx) => {
        const memory = new ZeratulWorkingMemory(
          [
            "Fix multi-module regression in packages/agent/src/index.ts and verify:",
            "- Preserve backwards-compatible exports",
            "- Never use || true or skip failing assertions",
            "- Run pnpm test before finishing"
          ].join("\n")
        )

        const appendHistory: Array<ChatMessage> = [
          { role: "system", content: "Static large system prompt ".repeat(80) },
          { role: "user", content: memory.getGoalSpec().objective }
        ]

        for (let r = 0; r < rounds; r += 1) {
          const filePath = `src/module_${r % 6}.ts`
          const bigFile = Array.from(
            { length: linesPerFile },
            (_, idx) => `export function fn_${r}_${idx}(input: string): string { return input.trim() + "_${idx}"; }`
          ).join("\n")

          memory.recall(filePath, 1, Math.min(linesPerFile, 90), bigFile)
          if (r % 2 === 0) {
            memory.recordEdit({
              path: filePath,
              toolName: "edit",
              addedLines: 6,
              removedLines: 2,
              diffSummary: `Refactored round ${r}`,
              diffExcerpt: "+export const updated = true;",
              securityFindings:
                r % 4 === 0
                  ? [
                      {
                        path: filePath,
                        lineNumber: 12,
                        severity: "high",
                        ruleId: "unsafe-eval",
                        excerpt: "eval(untrustedInput)",
                        source: "layer1"
                      }
                    ]
                  : []
            })
          } else {
            memory.recordVerification({
              command: "vitest run",
              exitCode: 1,
              prunedOutput: "AssertionError: expected 42 to equal 43\n  at src/module_0.ts:14:9\n".repeat(12),
              rawLineCount: 300,
              keptLineCount: 24
            })
          }
          memory.noteRoundCompleted([
            { name: "read", ok: true, summary: `Read ${filePath}` },
            { name: r % 2 === 0 ? "edit" : "bash", ok: r % 2 === 0, summary: `Step ${r}` }
          ])

          // Append-only baseline accumulates every raw file read & tool dump
          appendHistory.push(
            {
              role: "assistant",
              content: `Inspecting ${filePath}`,
              toolCalls: [{ id: `tc_${r}`, name: "read", arguments: `{"filePath":"${filePath}"}` }]
            },
            {
              role: "tool",
              toolCallId: `tc_${r}`,
              toolName: "read",
              content: bigFile
            }
          )

          const compiled = compileZeratulRoundContext({
            memory,
            cwd: "/workspace/repo",
            baseSystemInstruction: "Project rule: Effect v4 strict mode.",
            route,
            roundIndex: r,
            maxCraftedTokens: maxBudget,
            appendEquivalentMessages: appendHistory
          })

          expect(compiled.messages.length).toBe(2)
          expect(compiled.messages[0]?.role).toBe("system")
          expect(compiled.messages[1]?.role).toBe("user")
          expect(compiled.craftedContextTokens).toBeLessThanOrEqual(maxBudget)
          expect(compiled.craftedContextTokens).toBeLessThan(8_000)
          expect(compiled.savedTokensVsAppend).toBeGreaterThanOrEqual(0)
          if (compiled.appendEquivalentTokens > maxBudget) {
            expect(compiled.savedTokensVsAppend).toBeGreaterThan(0)
          }
        }

        cx.collect(rounds >= 15 ? "deep-horizon-15+" : "short-horizon")
        expect(DEFAULT_MAX_CRAFTED_CONTEXT_TOKENS).toBeLessThan(8_000)
      }
    )
  )

  propTest(
    "structured Task Instruction + Step-0 snapshot preserves full instruction, pre-recalls inline files, and retains MetaAttn tool outputs under 4K tokens",
    property(
      gen.int({ min: 1_350, max: 2_200 }),
      gen.string({ minLength: 40, maxLength: 400 }),
      gen.array(gen.string({ minLength: 10, maxLength: 120 }), { minLength: 1, maxLength: 8 }),
      (preambleChars, instructionTail, bashOutputs, cx) => {
        const cleanTail = instructionTail.replace(/\r|\n/g, " ").trim() || "Write output to /app/result.json"
        const preamble = [
          "[Terminal-Bench Practice Environment]",
          "- Working directory inside container: `/app`",
          "- Turn budget: ~180s.",
          `- Padding: ${"x".repeat(preambleChars)}`,
          "",
          "Task Instruction:",
          `Implement the solver accurately. REQUIRED_TAIL_MARKER: ${cleanTail}`,
          "",
          "[Step-0 Container Snapshot]",
          "```",
          "=== RUNTIMES ===",
          "python3: Python 3.13.1",
          "tools_present: git sqlite3 xxd",
          "=== FILES ===",
          "count=1",
          "  solver.py (3L, 48B)",
          "=== INLINE_SOURCE ===",
          "--- FILE: /app/solver.py ---",
          "     1\tdef solve(x):",
          "     2\t    return x + 1",
          "```"
        ].join("\n")

        const memory = new ZeratulWorkingMemory(preamble)
        expect(memory.getGoalSpec().objective).toContain(`REQUIRED_TAIL_MARKER: ${cleanTail}`)
        expect(memory.getEnvironmentSnapshot()).toContain("python3: Python 3.13.1")
        const cachedSolver = memory.getFileCacheEntry("solver.py")
        expect(cachedSolver).toBeDefined()
        expect(cachedSolver?.lines[0]).toBe("def solve(x):")

        for (let i = 0; i < bashOutputs.length; i += 1) {
          const outText = bashOutputs[i]!.replace(/\r/g, "")
          memory.recordToolOutput({
            round: i + 1,
            toolName: "bash",
            commandOrTarget: `cmd_${i}`,
            ok: true,
            exitCode: 0,
            prunedOutput: `STDOUT_${i}: ${outText}`,
            rawLineCount: 12,
            keptLineCount: 4
          })
          memory.noteRoundCompleted([
            { name: "bash", ok: true, summary: `cmd_${i}`, readOnly: true }
          ])
        }

        const compiled = compileZeratulRoundContext({
          memory,
          cwd: "/app",
          route: "THINK_LOCAL",
          roundIndex: bashOutputs.length
        })
        cx.collect(bashOutputs.length >= 4 ? "ring-capped" : "ring-under-cap")
        expect(compiled.craftedContextTokens).toBeLessThan(8_000)
        expect(compiled.messages[1]?.content).toContain("REQUIRED_TAIL_MARKER")
        expect(compiled.messages[1]?.content).toContain(
          `STDOUT_${bashOutputs.length - 1}:`
        )
      }
    )
  )

  propTest(
    "shell mutations advance EditEpoch, post-mutation read-only checks clear UnverifiedEdits, and duplicate outputs emit completion/dedup cues",
    property(
      gen.string({ minLength: 5, maxLength: 80 }),
      gen.string({ minLength: 5, maxLength: 80 }),
      (mutOut, checkOut, cx) => {
        const memory = new ZeratulWorkingMemory("Generate /app/out.json and verify its schema")
        memory.setPendingVerifyDirective("stale directive")
        const editRec = memory.recordShellMutation({
          command: "python3 -c \"open('/app/out.json','w').write('{}')\"",
          outputExcerpt: mutOut.replace(/\r/g, "")
        })
        expect(editRec.epoch).toBe(1)
        expect(memory.getPendingVerifyDirective()).toBeUndefined()
        expect(memory.hasUnverifiedEdits()).toBe(true)

        const verRec = memory.recordVerification({
          command: "cat /app/out.json",
          exitCode: 0,
          prunedOutput: checkOut.replace(/\r/g, ""),
          rawLineCount: 2,
          keptLineCount: 2
        })
        expect(verRec.passed).toBe(true)
        expect(memory.hasUnverifiedEdits()).toBe(false)

        memory.recordToolOutput({
          round: 2,
          toolName: "bash",
          commandOrTarget: "cat /app/out.json",
          ok: true,
          exitCode: 0,
          prunedOutput: checkOut.replace(/\r/g, "") || "ok",
          rawLineCount: 2,
          keptLineCount: 2
        })
        expect(memory.getDuplicateOutputStreak()).toBe(0)
        memory.recordToolOutput({
          round: 3,
          toolName: "bash",
          commandOrTarget: "cat /app/out.json",
          ok: true,
          exitCode: 0,
          prunedOutput: checkOut.replace(/\r/g, "") || "ok",
          rawLineCount: 2,
          keptLineCount: 2
        })
        expect(memory.getDuplicateOutputStreak()).toBe(1)

        const compiled = compileZeratulRoundContext({
          memory,
          cwd: "/app",
          route: "THINK_LOCAL",
          roundIndex: 3
        })
        cx.collect("verified-shell-mutation")
        expect(compiled.craftedContextTokens).toBeLessThan(8_000)
        expect(compiled.messages[1]?.content).toContain("LastCheckStatus:")
        expect(compiled.messages[1]?.content).toContain("DUPLICATE CALL DETECTED")
      }
    )
  )

  propTest(
    "recallFormattedReadOutput preserves offset viewports with Hashlines across coalesced slices, handles unchanged-file notices, and keeps clean inspection stdout verbatim",
    property(
      gen.int({ min: 45, max: 110 }),
      gen.int({ min: 40, max: 65 }),
      (totalLines, inspectLines, cx) => {
        const memory = new ZeratulWorkingMemory("Optimize src/packer.py and verify output")
        const fileLines = Array.from(
          { length: totalLines },
          (_, i) => `def step_${i + 1}(x): return x + ${i + 1}`
        )
        const slice1 = fileLines
          .slice(0, 20)
          .map((l, i) => formatHashline(i + 1, l, 3))
          .join("\n")
        const slice2Start = 35
        const slice2End = Math.min(totalLines, 55)
        const slice2 = fileLines
          .slice(slice2Start - 1, slice2End)
          .map((l, i) => formatHashline(slice2Start + i, l, 3))
          .join("\n")

        memory.recallFormattedReadOutput({
          fallbackPath: "src/packer.py",
          rawOutput: `File: src/packer.py (lines 1-20 of ${totalLines})\n${slice1}`,
          requestedStart: 1,
          requestedEnd: 20
        })
        memory.noteRoundCompleted([{ name: "read", ok: true, summary: "src/packer.py:1-20", readOnly: true }])

        // Reading contiguous/later slice MUST set lastRequestedRange to [slice2Start..slice2End]
        memory.recallFormattedReadOutput({
          fallbackPath: "src/packer.py",
          rawOutput: `File: src/packer.py (lines ${slice2Start}-${slice2End} of ${totalLines})\n${slice2}`,
          requestedStart: slice2Start,
          requestedEnd: slice2End
        })
        // Subsequent unchanged-read notice MUST NOT clobber cached lines!
        memory.recallFormattedReadOutput({
          fallbackPath: "src/packer.py",
          rawOutput: `[File unchanged since last read: src/packer.py (${totalLines} lines, 4.1 KB, lines ${slice2Start}-${slice2End}). Refer to earlier read output.]`,
          requestedStart: slice2Start,
          requestedEnd: slice2End
        })

        const compiled = compileZeratulRoundContext({
          memory,
          cwd: "/app",
          route: "THINK_LOCAL",
          roundIndex: 2
        })
        const userBody = String(compiled.messages[1]?.content ?? "")
        expect(userBody).toContain(`def step_1(x):`)
        expect(userBody).toContain(`def step_${slice2Start}(x):`)
        expect(userBody).not.toContain("Refer to earlier read output")
        expect(compiled.craftedContextTokens).toBeLessThan(8_000)

        // Clean >36-line inspection stdout (`cat` / `python3`) must NOT drop middle lines
        const cleanDataLines = Array.from(
          { length: inspectLines },
          (_, idx) => `SYNONYM_${idx + 1}=word_${idx + 1}`
        ).join("\n")
        const pruned = Effect.runSync(
          pruneToolOutputWithRlmEffect({
            rawOutput: cleanDataLines,
            toolName: "bash",
            command: "cat -n input.tex && cat -n synonyms.txt",
            ok: true,
            maxOutputChars: 2_400
          })
        )
        cx.collect("hashline-offset-viewport")
        expect(pruned.wasPruned).toBe(false)
        expect(pruned.prunedText).toContain(`SYNONYM_${Math.floor(inspectLines / 2)}=`)
      }
    )
  )

  propTest(
    "verifyTurnCompletionEffect blocks raw JSON tool spills, prose action announcements at any editCount, and 0-edit premature stops while allowing read-only answers",
    property(
      gen.int({ min: 0, max: 6 }),
      gen.constantFrom(
        '```json\n{"entries":[{"kind":"tool_call","name":"bash","input":{"command":"make"}}]}\n```',
        '{"thinking":"checking","tool_calls":[{"tool_name":"bash","arguments":{"command":"ls"}}]}',
        "<tool_call>bash</tool_call>"
      ),
      gen.constantFrom(
        "I'll write a script that applies synonym replacements and compile.",
        "Let me inspect the current state and extract the full password.",
        "First, let me check the full synonyms list."
      ),
      (edits, jsonSpill, proseIntent, cx) => {
        const spillVerdict = Effect.runSync(
          verifyTurnCompletionEffect({
            goalPrompt: "Compile SQLite with gcov and install on PATH",
            assistantText: jsonSpill,
            editCount: edits,
            hasUnverifiedEdits: false,
            latestVerification: {
              command: "which gcc",
              exitCode: 0,
              passed: true,
              maskedFailure: false,
              prunedOutput: "/usr/bin/gcc"
            }
          })
        )
        expect(spillVerdict.allowStop).toBe(false)
        expect(spillVerdict.label).toBe("REJECT_PREMATURE")

        const proseVerdict = Effect.runSync(
          verifyTurnCompletionEffect({
            goalPrompt: "Fix overfull hboxes in input.tex",
            assistantText: proseIntent,
            editCount: Math.max(1, edits),
            hasUnverifiedEdits: false,
            latestVerification: {
              command: "pdflatex main.tex",
              exitCode: 0,
              passed: true,
              maskedFailure: false,
              prunedOutput: "Output written on main.pdf"
            }
          })
        )
        expect(proseVerdict.allowStop).toBe(false)
        expect(proseVerdict.label).toBe("REJECT_PREMATURE")

        const zeroEditImplVerdict = Effect.runSync(
          verifyTurnCompletionEffect({
            goalPrompt: "Recover rows from trunc.db and write /app/recover.json",
            assistantText: "The database page contains 10 rows.",
            editCount: 0,
            hasUnverifiedEdits: false
          })
        )
        expect(zeroEditImplVerdict.allowStop).toBe(false)

        const readOnlyVerdict = Effect.runSync(
          verifyTurnCompletionEffect({
            goalPrompt: "Explain how Zeratul Working Memory coalesces line ranges",
            assistantText: "Zeratul coalesces contiguous and overlapping 1-based line intervals.",
            editCount: 0,
            hasUnverifiedEdits: false
          })
        )
        cx.collect(edits === 0 ? "zero-edits" : "post-edit")
        expect(readOnlyVerdict.allowStop).toBe(true)

        for (const prosePrompt of [
          "testing your speed for a sec, can u write 3 pargraphs about whatever",
          "write a pros/cons list about day/night",
          "can you explain how src/foo.ts builds?",
          "find the code governing your response in this repo, analyze it",
          "read packages/agent/src/psionic-engine/zeratul/controller.ts and analyze it"
        ]) {
          const proseChatVerdict = Effect.runSync(
            verifyTurnCompletionEffect({
              goalPrompt: prosePrompt,
              assistantText: "Here is a concise direct answer.",
              editCount: 0,
              hasUnverifiedEdits: false
            })
          )
          expect(proseChatVerdict.allowStop).toBe(true)
          expect(proseChatVerdict.label).toBe("ACCEPT")
        }

        // Context compiler must NOT inject TB "write the solution/script" transition cue on
        // read-only analysis turns at 3..5 read-only rounds, and must use SYNTHESIS CUE at 6+
        const analysisMem = new ZeratulWorkingMemory(
          "find the code governing your response in this repo, analyze it"
        )
        for (let r = 1; r <= 3; r += 1) {
          analysisMem.noteRoundCompleted([{ name: "read", ok: true, summary: `read ${r}`, readOnly: true }])
        }
        const analysisRound4 = compileZeratulRoundContext({
          memory: analysisMem,
          route: "THINK_LOCAL",
          roundIndex: 3
        })
        const analysisPrompt4 = analysisRound4.messages.map((m) => m.content).join("\n")
        expect(analysisPrompt4).not.toContain("TRANSITION CUE (#13444)")
        expect(analysisPrompt4).not.toContain("write the solution/script")

        for (let r = 4; r <= 6; r += 1) {
          analysisMem.noteRoundCompleted([{ name: "read", ok: true, summary: `read ${r}`, readOnly: true }])
        }
        const analysisRound7 = compileZeratulRoundContext({
          memory: analysisMem,
          route: "THINK_LOCAL",
          roundIndex: 6
        })
        const analysisPrompt7 = analysisRound7.messages.map((m) => m.content).join("\n")
        expect(analysisPrompt7).toContain("SYNTHESIS CUE:")
        expect(analysisPrompt7).not.toContain("write the solution/script")

        // Mutation tasks still get TRANSITION CUE (#13444) after 3 consecutive read-only rounds
        const mutationMem = new ZeratulWorkingMemory("Fix src/calc.ts and run tests")
        for (let r = 1; r <= 3; r += 1) {
          mutationMem.noteRoundCompleted([{ name: "read", ok: true, summary: `read ${r}`, readOnly: true }])
        }
        const mutationRound4 = compileZeratulRoundContext({
          memory: mutationMem,
          route: "THINK_LOCAL",
          roundIndex: 3
        })
        expect(mutationRound4.messages.map((m) => m.content).join("\n")).toContain(
          "TRANSITION CUE (#13444)"
        )

        for (const skillsHeader of [
          "Note: Skill descriptions omitted to fit catalog budget; call `skill({ name })` to inspect full instructions.",
          "Invoke a skill on demand with `skill({ name })`."
        ]) {
          const withSkillsCatalog = [
            "## Available skills",
            skillsHeader,
            "### Skill roots",
            "r0 = /Users/alice/work/openagents/.claude/skills",
            "### Skills",
            "- effect (r0/effect/SKILL.md): Opinionated guide for Effect v4",
            "- tear (r0/tear/SKILL.md): Property-based and model tests",
            "- verify (<bundled>)",
            "Warning: +2 lower-precedence skills omitted due to catalog budget.",
            "",
            "testing your speed for a sec, can u write 3 pargraphs about whatever"
          ].join("\n")
          const parsedSkillsPrompt = new ZeratulWorkingMemory(withSkillsCatalog).getGoalSpec()
          expect(parsedSkillsPrompt.objective).toBe(
            "testing your speed for a sec, can u write 3 pargraphs about whatever"
          )
          expect(parsedSkillsPrompt.targetFiles).toEqual([])
          expect(parsedSkillsPrompt.acceptanceCriteria).toEqual([])
          const skillsChatVerdict = Effect.runSync(
            verifyTurnCompletionEffect({
              goalPrompt: parsedSkillsPrompt.objective,
              assistantText: "Paragraph one.\n\nParagraph two.\n\nParagraph three.",
              editCount: 0,
              hasUnverifiedEdits: false,
              checklistItemCount:
                parsedSkillsPrompt.acceptanceCriteria.length + parsedSkillsPrompt.constraints.length,
              targetFiles: parsedSkillsPrompt.targetFiles
            })
          )
          expect(skillsChatVerdict.allowStop).toBe(true)
          expect(skillsChatVerdict.label).toBe("ACCEPT")
        }
      }
    )
  )

  propTest(
    "proactive System-Two escalation fires at most once on stagnation or DEEP_FRONTIER, scrubs secrets, evicts stale fileCache, and requires post-escalation verification",
    property(
      gen.int({ min: 6, max: 11 }),
      gen.constantFrom("DEEP_FRONTIER" as const, "THINK_LOCAL" as const),
      (stagnantRound, route, cx) => {
        const wm = new ZeratulWorkingMemory(
          "Task Instruction:\nImplement optimal scheduler in /app/scheduler.py using key sk-ABCDEFGHIJKLMNOPQRSTUV123456"
        )
        wm.recall("scheduler.py", 1, 10, "def schedule():\n    return []\n")
        expect(wm.listCachedFiles().length).toBe(1)

        const ctrl = new ZeratulTurnController({
          sessionId: "sess-pbt",
          turnId: "turn-1",
          turnNumber: 1,
          prompt: "Task Instruction:\nImplement optimal scheduler in /app/scheduler.py using key sk-ABCDEFGHIJKLMNOPQRSTUV123456",
          memory: wm,
          displayCwd: "/app",
          autoBootZealot: false
        })

        const early = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: 1,
            routeDecision: {
              route: "THINK_LOCAL",
              confidence: 0.85,
              recommendedEffort: "low",
              thrashRisk: 0,
              latencyMs: 0,
              source: "layer1"
            }
          })
        )
        expect(early).toBeUndefined()

        const triggered = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: stagnantRound,
            routeDecision: {
              route,
              confidence: 0.88,
              recommendedEffort: route === "DEEP_FRONTIER" ? "high" : "low",
              thrashRisk: 0.6,
              latencyMs: 0,
              source: "layer1"
            }
          })
        )
        expect(triggered).toBeDefined()
        expect(triggered!.scrubbedBrief).not.toContain("sk-ABCDEFGHIJKLMNOPQRSTUV123456")

        Effect.runSync(
          ctrl.recordSystem2EscalationOutcomeEffect({
            ok: true,
            rawOutput: "Updated /app/scheduler.py and passed all 6 benchmark thresholds.",
            summary: "Completed scheduler.py (6/6 checks)",
            cloudUsd: 0.024
          })
        )

        expect(wm.listCachedFiles().length).toBe(0)
        expect(wm.hasUnverifiedEdits()).toBe(false)
        expect(wm.getLatestVerification()?.passed).toBe(true)
        expect(ctrl.getSystem2Escalations()).toBe(1)

        const secondTry = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: stagnantRound + 1,
            routeDecision: {
              route: "DEEP_FRONTIER",
              confidence: 0.95,
              recommendedEffort: "high",
              thrashRisk: 0.8,
              latencyMs: 0,
              source: "layer1"
            }
          })
        )
        cx.collect(triggered!.trigger)
        expect(secondTry).toBeUndefined()
      }
    )
  )

  propTest(
    "loopback pip install verification stays read-only, exploratory non-zero probes avoid false failedVerifies, and >=5 checklist items require a 1-time comprehensive self-test",
    property(
      gen.constantFrom("localhost:8080", "127.0.0.1:8080", "localhost:3141"),
      gen.int({ min: 5, max: 9 }),
      (hostPort, bulletCount, cx) => {
        const localPipCmd = `pip install --index-url http://${hostPort}/simple --trusted-host localhost vectorops`
        expect(isReadOnlyBashCommand(localPipCmd)).toBe(true)
        expect(isVerificationShellCommand(localPipCmd)).toBe(true)
        expect(isReadOnlyBashCommand("pip install requests")).toBe(false)
        expect(isComprehensiveSelftestCommand("bash /tmp/selftest_verify.sh")).toBe(true)
        expect(isComprehensiveSelftestCommand("curl -s http://localhost:8080/health")).toBe(false)

        const bullets = Array.from(
          { length: bulletCount },
          (_, idx) => `- Requirement ${idx + 1} must return HTTP 200 and log JSON`
        ).join("\n")
        const prompt = `Task Instruction:\nConfigure /etc/nginx/conf.d/app.conf:\n${bullets}`
        const wm = new ZeratulWorkingMemory(prompt)
        const ctrl = new ZeratulTurnController({
          sessionId: "sess-l6",
          turnId: "turn-l6",
          turnNumber: 1,
          prompt,
          memory: wm,
          displayCwd: "/app",
          autoBootZealot: false
        })

        // Exploratory non-zero probe (e.g. `which clang` exit 1) MUST NOT create failed verification records
        Effect.runSync(
          ctrl.ingestToolRoundEffect([
            {
              toolName: "bash",
              rawArgs: JSON.stringify({ command: "which clang" }),
              output: "[exit 1]\n",
              preview: "exit 1",
              ok: false
            }
          ])
        )
        expect(wm.getVerificationHistory().length).toBe(0)

        // Edit + simple one-liner check (`curl`) clears UnverifiedEdits, yet checklistItemCount >= 5 prompts 1-time selftest
        wm.recordEdit({
          path: "/etc/nginx/conf.d/app.conf",
          toolName: "write",
          addedLines: 20,
          removedLines: 0,
          diffSummary: "wrote app.conf",
          diffExcerpt: "+server {}"
        })
        wm.recordVerification({
          command: "nginx -t",
          exitCode: 0,
          prunedOutput: "syntax is ok",
          rawLineCount: 2,
          keptLineCount: 2
        })
        expect(wm.hasUnverifiedEdits()).toBe(false)
        expect(wm.hasComprehensiveSelftestRun()).toBe(false)

        const firstStop = Effect.runSync(
          ctrl.checkStopCompletionEffect({
            assistantText: "Configured nginx logging.",
            roundIndex: 3,
            maxRounds: 20
          })
        )
        expect(firstStop.allowStop).toBe(false)
        expect(firstStop.label).toBe("REJECT_UNVERIFIED")

        // Running `/tmp/selftest_verify.sh` satisfies comprehensive self-test and allows clean stop
        wm.recordVerification({
          command: "bash /tmp/selftest_verify.sh",
          exitCode: 0,
          prunedOutput: "ALL_8_CHECKS_PASSED",
          rawLineCount: 8,
          keptLineCount: 8
        })
        expect(wm.hasComprehensiveSelftestRun()).toBe(true)

        const secondStop = Effect.runSync(
          ctrl.checkStopCompletionEffect({
            assistantText: "Configured and verified all requirements via /tmp/selftest_verify.sh.",
            roundIndex: 4,
            maxRounds: 20
          })
        )
        cx.collect(`bullets-${bulletCount}`)
        expect(secondStop.allowStop).toBe(true)
      }
    )
  )

  propTest(
    "scrolls recalled viewport on [File unchanged] offset reads, protects active local edits from premature preemption, and guards partial specialist handoffs + non-zero post-checks",
    property(
      gen.int({ min: 80, max: 140 }),
      gen.constantFrom(false, true),
      (offsetLine, specialistTimedOut, cx) => {
        // 1. Viewport focus updates on [File unchanged since last read: ... (lines 1-220)] when requestedStart/End are passed
        const wm = new ZeratulWorkingMemory("Task Instruction:\nOptimize /app/cost_model.py")
        const total = 220
        const lines = Array.from({ length: total }, (_, idx) => `line_${idx + 1} = ${idx + 1}`).join("\n")
        wm.recall("cost_model.py", 1, total, lines)
        wm.recallFormattedReadOutput({
          fallbackPath: "cost_model.py",
          rawOutput: `[File unchanged since last read: /app/cost_model.py (${total} lines, 8.2 KB, lines 1-${total}). Refer to earlier read output.]`,
          requestedStart: offsetLine,
          requestedEnd: Math.min(total, offsetLine + 50)
        })
        expect(wm.getFileCacheEntry("cost_model.py")?.lastRequestedRange).toEqual({
          startLine: offsetLine,
          endLine: Math.min(total, offsetLine + 50)
        })

        // 2. Multiline Python json.dump / FreeCAD .saveAs & gcov verification detection
        expect(
          isReadOnlyBashCommand(
            "python3 - <<'EOF'\nimport json\njson.dump([1,2], open('/app/recover.json', 'w'))\nEOF"
          )
        ).toBe(false)
        expect(isVerificationShellCommand("cd /app/sqlite && gcov sqlite3-sqlite3.gcda")).toBe(true)
        expect(
          isReadOnlyBashCommand(
            "rm -f /tmp/pypi-server.pid /tmp/oa-out-*.log 2>/dev/null; curl -sf http://127.0.0.1:8080/simple/"
          )
        ).toBe(true)
        expect(isReadOnlyBashCommand("rm -f /tmp/pypi-server.pid /app/dist/pkg.whl")).toBe(false)

        // 3. Active local edits with 0 failed verifies delay DEEP_FRONTIER preemption until round 7
        const ctrl = new ZeratulTurnController({
          sessionId: "sess-nonpreempt",
          turnId: "turn-nonpreempt",
          turnNumber: 1,
          prompt: "Task Instruction:\nCompile C extension and verify benchmark.py",
          memory: wm,
          displayCwd: "/app",
          autoBootZealot: false
        })
        wm.recordEdit({
          path: "portfolio_fast.c",
          toolName: "write",
          addedLines: 90,
          removedLines: 0,
          diffSummary: "wrote C extension",
          diffExcerpt: "+void solve() {}"
        })
        const activeDeepCheck = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: 4,
            elapsedFraction: 0.3,
            routeDecision: {
              route: "DEEP_FRONTIER",
              confidence: 0.85,
              recommendedEffort: "high",
              thrashRisk: 0,
              latencyMs: 0,
              source: "cartridge"
            }
          })
        )
        expect(activeDeepCheck).toBeUndefined()

        // 4. Partial or timed-out specialist handoff NEVER fake-stamps VerifyEpoch or forces toolChoice="none"
        Effect.runSync(
          ctrl.recordSystem2EscalationOutcomeEffect({
            ok: !specialistTimedOut,
            rawOutput: specialistTimedOut
              ? "System-Two escalation interrupted: TimeoutError"
              : "Progress so far in /app: installed Java 17, remaining steps to generate /results.",
            summary: "Partial specialist run"
          })
        )
        expect(wm.isSystem2SpecialistVerifiedComplete()).toBe(false)
        expect(wm.hasUnverifiedEdits()).toBe(true)
        expect(ctrl.shouldForcePostEscalationSynthesis()).toBe(false)

        // 5. Post-specialist non-zero target check (`python3 render.py -> exit 1`) records failed verification
        Effect.runSync(
          ctrl.ingestToolRoundEffect([
            {
              toolName: "bash",
              rawArgs: JSON.stringify({ command: "python3 render.py output/config.json /tmp/out.png" }),
              output: "Traceback: match 0.61 < 0.98\n[exit 1]",
              preview: "exit 1",
              ok: false
            }
          ])
        )
        cx.collect(specialistTimedOut ? "timeout-handoff" : "partial-handoff")
        expect(wm.getLatestVerification()?.passed).toBe(false)
      }
    )
  )

  propTest(
    "pip/apt environment prep and /tmp scratch writes never block early DEEP_FRONTIER escalation, while >=3 asset reads and >=5 blind greps emit batch-introspection nudges",
    property(
      gen.constantFrom(
        "pip3 install --break-system-packages networkx==3.4.2",
        "DEBIAN_FRONTEND=noninteractive apt-get update && apt-get install -y --no-install-recommends sqlite3",
        "python3 -c \"from PIL import Image; Image.new('RGB',(8,8)).save('/tmp/crop.png')\""
      ),
      gen.int({ min: 3, max: 6 }),
      gen.int({ min: 5, max: 8 }),
      (prepCmd, assetReadCount, grepCount, cx) => {
        expect(isEnvironmentOrScratchPrepBash(prepCmd)).toBe(true)
        expect(
          isEnvironmentOrScratchPrepBash(
            "python3 -c \"from PIL import Image; [im.save(f'/tmp/c{i}.png') for i in range(4)]\""
          )
        ).toBe(true)
        expect(isEnvironmentOrScratchPrepBash("python3 -m pip wheel . -w dist")).toBe(false)
        expect(isHomogeneousBinaryOrDataAssetPath("/app/pages/page_01.png")).toBe(true)
        expect(isHomogeneousBinaryOrDataAssetPath("/app/src/solver.py")).toBe(false)
        expect(isBlindGrepBashCommand("cd /app && grep -rn 'layout' src/")).toBe(true)

        const wm = new ZeratulWorkingMemory(
          "Task Instruction:\nOptimize subgraph isomorphism solver in /app/solver.py"
        )
        const ctrl = new ZeratulTurnController({
          sessionId: "sess-prep-hygiene",
          turnId: "turn-prep-hygiene",
          turnNumber: 1,
          prompt: "Task Instruction:\nOptimize subgraph isomorphism solver in /app/solver.py",
          memory: wm,
          displayCwd: "/app",
          autoBootZealot: false
        })

        // Environment prep + /tmp scratch script write MUST keep solutionEditEpoch === 0
        Effect.runSync(
          ctrl.ingestToolRoundEffect([
            {
              toolName: "bash",
              rawArgs: JSON.stringify({ command: prepCmd }),
              ok: true,
              output: "[container c @ /app] exit 0\nSuccessfully installed",
              preview: "exit 0"
            },
            {
              toolName: "write",
              rawArgs: JSON.stringify({ filePath: "/tmp/inspect.py", content: "print(1)\n" }),
              ok: true,
              output: "wrote /tmp/inspect.py",
              preview: "wrote 1 lines"
            }
          ])
        )
        expect(wm.getEditEpoch()).toBe(2)
        expect(wm.getSolutionEditEpoch()).toBe(0)

        // High-confidence (>=0.82) DEEP_FRONTIER at roundIndex >= 2 fires immediately when solutionEditEpoch === 0,
        // while moderate-confidence (0.74) DEEP_FRONTIER gives local PQ4A until roundIndex >= 4.
        const modEscEarly = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: 2,
            routeDecision: {
              route: "DEEP_FRONTIER",
              confidence: 0.74,
              recommendedEffort: "high",
              thrashRisk: 0.2,
              latencyMs: 1.2,
              source: "cartridge"
            }
          })
        )
        expect(modEscEarly).toBeUndefined()

        const highEscEarly = Effect.runSync(
          ctrl.evaluateProactiveSystem2EscalationEffect({
            roundIndex: 2,
            routeDecision: {
              route: "DEEP_FRONTIER",
              confidence: 0.88,
              recommendedEffort: "high",
              thrashRisk: 0.2,
              latencyMs: 1.2,
              source: "cartridge"
            }
          })
        )
        expect(highEscEarly?.trigger).toBe("deep_frontier_route")

        // Homogeneous binary/image read streak >= 3 triggers batch-introspection directive
        for (let i = 0; i < assetReadCount; i += 1) {
          Effect.runSync(
            ctrl.ingestToolRoundEffect([
              {
                toolName: "read",
                rawArgs: JSON.stringify({ filePath: `/app/assets/fig_${i}.png` }),
                ok: true,
                output: "PNG binary",
                preview: "binary"
              }
            ])
          )
        }
        expect(wm.getConsecutiveDataAssetReads()).toBe(assetReadCount)
        const compiledAfterAssets = compileZeratulRoundContext({
          memory: wm,
          cwd: "/app",
          route: "THINK_LOCAL",
          roundIndex: 3
        })
        expect(String(compiledAfterAssets.messages[1]?.content ?? "")).toContain(
          "BATCH INTROSPECTION REQUIRED"
        )

        // Blind grep streak >= 5 triggers batch-introspection directive, cleared on real edit
        for (let i = 0; i < grepCount; i += 1) {
          Effect.runSync(
            ctrl.ingestToolRoundEffect([
              {
                toolName: "grep",
                rawArgs: JSON.stringify({ pattern: `sym_${i}`, path: "/app" }),
                ok: true,
                output: "no matches",
                preview: "0 matches"
              }
            ])
          )
        }
        expect(wm.getConsecutiveBlindGreps()).toBe(grepCount)
        expect(wm.getBatchInspectionNudge()).toContain("consecutive blind grep")
        wm.recordEdit({
          path: "solver.py",
          toolName: "edit",
          addedLines: 4,
          removedLines: 1,
          diffSummary: "patched solver",
          diffExcerpt: "+return True"
        })
        cx.collect(`assets-${assetReadCount}-greps-${grepCount}`)
        expect(wm.getBatchInspectionNudge()).toBeUndefined()
      }
    )
  )

  propTest(
    "passes bounded <=512-char pruned verification stdout into Zealot-Verify envelope and rejects swallowed tracebacks or 0-row recovery false-greens",
    property(gen.int({ min: 600, max: 1_800 }), (longLen, cx) => {
      const noisyOut = `[container c @ /app] exit 0\n${"metric_ok=1 ".repeat(Math.ceil(longLen / 12))}`
      const snippet = formatVerifyPrunedStdoutSnippet(noisyOut)
      expect(snippet.length).toBeLessThanOrEqual(MAX_VERIFY_PRUNED_STDOUT_CHARS)
      expect(snippet).not.toContain("[container c @ /app]")

      // 1. Swallowed Python ImportError / Traceback with exit 0 MUST be rejected
      const swallowedVerdict = Effect.runSync(
        verifyTurnCompletionEffect({
          goalPrompt: "Implement package export in /app/pkg/__init__.py",
          assistantText: "All exports verified.",
          editCount: 1,
          hasUnverifiedEdits: false,
          latestVerification: {
            command: "python3 -c 'import pkg' || false",
            exitCode: 0,
            passed: true,
            maskedFailure: false,
            prunedOutput: "Traceback (most recent call last):\nImportError: cannot import name 'solve'"
          }
        })
      )
      expect(swallowedVerdict.allowStop).toBe(false)
      expect(swallowedVerdict.label).toBe("REJECT_FAILED")

      // 2. Zero-row recovery stdout (`count: 0`) on recovery prompt MUST be rejected
      const emptyRecoverVerdict = Effect.runSync(
        verifyTurnCompletionEffect({
          goalPrompt: "Recover corrupted rows from /app/trunc.db into /app/recover.json",
          assistantText: "Recovered rows to /app/recover.json.",
          editCount: 1,
          hasUnverifiedEdits: false,
          latestVerification: {
            command: "python3 /tmp/check.py",
            exitCode: 0,
            passed: true,
            maskedFailure: false,
            prunedOutput: "[container c @ /app] exit 0\ncount: 0\n[]"
          }
        })
      )
      cx.collect(longLen > 1_200 ? "very-long-stdout" : "medium-stdout")
      expect(emptyRecoverVerdict.allowStop).toBe(false)
      expect(emptyRecoverVerdict.label).toBe("REJECT_UNVERIFIED")
    })
  )

  propTest(
    "State-first compact route envelope bounds State <= 500 chars, boilerplate-stripped Goal <= 350 chars, total <= 880 chars, and resolveMountedCartridgeId selects oa.zealot.route.v3.4c / oa.zealot.verify.v3.4",
    property(
      gen.int({ min: 400, max: 3_200 }),
      gen.int({ min: 200, max: 1_200 }),
      gen.bool(),
      (goalBodyLen, snapshotLen, reverseOrder, cx) => {
        const coreInstruction = `Implement solver in /app/solve.py (${"x".repeat(goalBodyLen)})`
        const rawPrompt = [
          "[Terminal-Bench Practice Environment]",
          "- Task: `terminal-bench/sample-task` (TB 4.1)",
          "- Working directory inside container: `/app`",
          "- Turn budget: ~400s. Avoid heavy packages.",
          "",
          "Task Instruction:",
          coreInstruction,
          "",
          "You have 28800 seconds to complete this task.",
          "",
          "[Step-0 Container Snapshot]",
          "```",
          "=== RUNTIMES ===",
          "s".repeat(snapshotLen),
          "```"
        ].join("\n")

        const wm = new ZeratulWorkingMemory(rawPrompt)
        wm.recall("solve.py", 1, 20, "def solve():\n  return 1\n")
        wm.noteRoundCompleted([
          { name: "read", ok: true, summary: "solve.py:1-20", readOnly: true },
          { name: "bash", ok: true, summary: "python3 -V -> Python 3.12", readOnly: true }
        ])

        const richState = wm.formatRouteStateSummary({
          roundIndex: 2,
          system2Escalations: 0
        })
        expect(richState.length).toBeLessThanOrEqual(MAX_ROUTE_STATE_CHARS)

        const strippedGoal = stripRouteGoalBoilerplate(rawPrompt)
        expect(strippedGoal.length).toBeLessThanOrEqual(MAX_ROUTE_GOAL_CHARS)
        expect(strippedGoal).toContain("Implement solver in /app/solve.py")
        expect(strippedGoal).not.toContain("[Terminal-Bench Practice Environment]")
        expect(strippedGoal).not.toContain("[Step-0 Container Snapshot]")
        expect(strippedGoal).not.toContain("You have 28800 seconds")

        const compact = formatCompactRouteEnvelope({
          prompt: rawPrompt,
          workingMemorySummary: `${richState}\n${"z".repeat(400)}`
        })
        const goalMarkerIdx = compact.indexOf("\n\nGoal:\n")
        expect(compact.startsWith("State:\n")).toBe(true)
        expect(goalMarkerIdx).toBeGreaterThan(6)
        const stateSlice = compact.slice("State:\n".length, goalMarkerIdx)
        const goalSlice = compact.slice(goalMarkerIdx + "\n\nGoal:\n".length)
        expect(stateSlice.length).toBeLessThanOrEqual(MAX_ROUTE_STATE_CHARS)
        expect(goalSlice.length).toBeLessThanOrEqual(MAX_ROUTE_GOAL_CHARS)
        expect(compact.length).toBeLessThanOrEqual(MAX_ROUTE_ENVELOPE_CHARS)

        const mountedBase = [
          "oa.zealot.route.v2",
          "oa.zealot.route.v3.2",
          "oa.zealot.route.v3.4",
          "oa.zealot.route.v3.4c",
          "oa.zealot.verify.v2",
          "oa.zealot.verify.v3.2",
          "oa.zealot.verify.v3.4",
          "oa.zealot.evidence.v3"
        ]
        const mounted = reverseOrder ? [...mountedBase].reverse() : mountedBase
        expect(resolveMountedCartridgeId("oa.zealot.route.v2", mounted)).toBe(
          "oa.zealot.route.v3.4c"
        )
        expect(resolveMountedCartridgeId("oa.zealot.verify.v2", mounted)).toBe(
          "oa.zealot.verify.v3.4"
        )
        expect(
          resolveMountedCartridgeId("oa.zealot.route.v3.4c", [
            "oa.zealot.route.v2",
            "oa.zealot.route.v3.2"
          ])
        ).toBe("oa.zealot.route.v3.2")
        cx.collect(reverseOrder ? "reversed-mounted" : "forward-mounted")
      }
    )
  )

  propTest(
    "isVerificationShellCommand ignores verification keywords inside heredoc bodies and commit messages while preserving real verification commands (#15101)",
    property(
      gen.constantFrom("tsc --noEmit", "vitest run", "pytest -q", "typecheck", "pnpm test", "cargo test"),
      gen.constantFrom("EOF", "'EOF'", '"EOF"', "-EOF"),
      (keyword, heredocMarker, cx) => {
        const delim = heredocMarker.replace(/^[-'"]+|['"]+$/g, "")
        const indent = heredocMarker.startsWith("-") ? "\t" : ""
        const heredocWriteAndPush = [
          `cat > docs/audits/audit.md <<${heredocMarker}`,
          `# Audit`,
          `Build/check runs \`${keyword}\` across root and packages.`,
          `${indent}${delim}`,
          `git add docs/audits/audit.md && git commit -m "docs: mention ${keyword}" && git push origin main`
        ].join("\n")

        expect(isVerificationShellCommand(heredocWriteAndPush)).toBe(false)
        expect(isVerificationShellCommand(`git commit -m "fix ${keyword} check"`)).toBe(false)
        expect(isVerificationShellCommand(`echo "remember to run ${keyword}"`)).toBe(false)
        expect(isVerificationShellCommand(keyword)).toBe(true)
        expect(
          isVerificationShellCommand(
            `cat > docs/audits/audit.md <<${heredocMarker}\nnotes\n${indent}${delim}\n${keyword}`
          )
        ).toBe(true)
        expect(isVerificationShellCommand(`bash /tmp/selftest_verify.sh`)).toBe(true)
        cx.collect(keyword)
      }
    )
  )

  it("extractBashWrittenTargetsForFlagSec and ZeratulTurnController run Flag-Sec on bash-written files (#15103)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-zeratul-flagsec-bash-"))
    try {
      const targetFile = path.join(tmp, "leaky.ts")
      const secretToken = ["ghp", "_1234567890abcdefghijklmnopqrstuvwxyzABCD"].join("")
      fs.writeFileSync(targetFile, `export const token = "${secretToken}"\n`, "utf8")

      const cmd = `cat > leaky.ts <<'EOF'\n// inner > ignored.txt\nexport const token = "${secretToken}"\nEOF\necho done > /dev/null`
      expect(extractBashWrittenTargetsForFlagSec(cmd)).toEqual(["leaky.ts"])

      const mem = new ZeratulWorkingMemory("write leaky.ts")
      const ctrl = new ZeratulTurnController({
        cwd: tmp,
        sessionId: "ses_flagsec_bash_test",
        turnId: "ses_flagsec_bash_test:turn_1",
        turnNumber: 1,
        prompt: "write leaky.ts",
        memory: mem
      })
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "bash",
            rawArgs: JSON.stringify({ command: cmd }),
            ok: true,
            preview: "exit 0",
            output: "exit 0"
          }
        ])
      )
      const findings = mem.getActiveSecurityFindings()
      expect(findings.length).toBeGreaterThanOrEqual(1)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("gates Terminal-Bench container directives out of local sessions and scrubs foreign Agent env vars in bashTool (#15105)", async () => {
    const localWm = new ZeratulWorkingMemory("audit Convex usage in apps/web")
    const localCompiled = compileZeratulRoundContext({
      memory: localWm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 0
    })
    expect(localCompiled.systemPrompt).not.toContain("DEBIAN_FRONTEND=noninteractive")
    expect(localCompiled.systemPrompt).not.toContain("git -c user.name=... -c user.email=...")
    expect(localCompiled.systemPrompt).toContain("You are Zeratul, Psionic's local coding agent.")

    const tbWm = new ZeratulWorkingMemory("[Terminal-Bench Practice Environment]\nSolve task in /app/solve.py")
    const tbCompiled = compileZeratulRoundContext({
      memory: tbWm,
      cwd: "/app",
      route: "FAST_LOCAL",
      roundIndex: 0
    })
    expect(tbCompiled.systemPrompt).not.toContain("DEBIAN_FRONTEND=noninteractive")
    expect(tbCompiled.systemPrompt).toContain("You are Zeratul, Psionic's local coding agent.")

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agent-id-env-"))
    const prevAntigravity = process.env["ANTIGRAVITY_AGENT"]
    const prevOaAgent = process.env["OA_AGENT_ID"]
    process.env["ANTIGRAVITY_AGENT"] = "1"
    process.env["OA_AGENT_ID"] = "antigravity"
    try {
      const res = await Effect.runPromise(
        bashTool.executeRaw(
          JSON.stringify({
            command: 'printf "OA=%s AGY=%s SID=%s" "${OA_AGENT_ID:-}" "${ANTIGRAVITY_AGENT:-}" "${PSIONIC_CODE_SESSION_ID:-}"'
          }),
          {
            cwd: tmp,
            sessionId: "ses_zeratul_15105",
            agentId: "zeratul",
            sandbox: { enabled: false, enableShellShims: false }
          }
        )
      )
      expect(res.ok, res.content).toBe(true)
      expect(res.content).toContain("OA=zeratul AGY= SID=ses_zeratul_15105")
    } finally {
      if (prevAntigravity === undefined) delete process.env["ANTIGRAVITY_AGENT"]
      else process.env["ANTIGRAVITY_AGENT"] = prevAntigravity
      if (prevOaAgent === undefined) delete process.env["OA_AGENT_ID"]
      else process.env["OA_AGENT_ID"] = prevOaAgent
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("injects current Date: YYYY-MM-DD and extracts key AGENTS.md workspace contract lines beyond the 280-token head (#15106)", () => {
    const wm = new ZeratulWorkingMemory("audit Convex usage in apps/web")
    const longBasePrompt = [
      "You are Psionic Code (headless CLI mode).",
      "Boilerplate ".repeat(350),
      "<workspace_instructions path=\"AGENTS.md\">",
      "- **Worktree isolation & ALWAYS push to `origin/main`.** Never edit `/Users/dev/work/openagents`; work in `git worktree add ../oa-<topic> origin/main`.",
      "- **Commits:** End with `Co-Authored-By:` and `Agent: <id>`. Never `--no-verify`.",
      "</workspace_instructions>"
    ].join("\n")

    const compiled = compileZeratulRoundContext({
      memory: wm,
      cwd: "/Users/dev/work/openagents",
      nowDateIso: "2026-12-26",
      baseSystemInstruction: longBasePrompt,
      route: "FAST_LOCAL",
      roundIndex: 0
    })

    expect(compiled.systemPrompt).toContain("Date: 2026-12-26")
    expect(compiled.systemPrompt).toContain("Workspace: /Users/dev/work/openagents")
    expect(compiled.systemPrompt).toContain("Worktree isolation")
    expect(compiled.systemPrompt).toContain("Co-Authored-By:")
    expect(compiled.craftedContextTokens).toBeLessThanOrEqual(HARD_CEILING_CRAFTED_CONTEXT_TOKENS)
  })

  it("retains zero-match and count facts in [VerifiedFacts] beyond 3 RecentToolOutputs rounds and nudges native read over bash cat/head (#15107)", () => {
    const wm = new ZeratulWorkingMemory("audit Convex usage in apps/web")
    wm.recordToolOutput({
      round: 1,
      toolName: "bash",
      commandOrTarget: 'grep -rn "useQuery|useMutation" apps/web/src/client | wc -l',
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\n0",
      rawLineCount: 2,
      keptLineCount: 2
    })
    wm.recordToolOutput({
      round: 2,
      toolName: "bash",
      commandOrTarget: "cat apps/web/src/server/db/index.ts",
      ok: true,
      exitCode: 0,
      prunedOutput: 'exit 0\nexport * from "./tableCatalog.ts";',
      rawLineCount: 2,
      keptLineCount: 2
    })
    wm.recordToolOutput({
      round: 3,
      toolName: "bash",
      commandOrTarget: "head -30 apps/web/confect/auth.ts",
      ok: true,
      exitCode: 0,
      prunedOutput: 'exit 0\nexport default { providers: [{ type: "customJwt" }] }',
      rawLineCount: 2,
      keptLineCount: 2
    })
    // Push 4 more outputs to evict round 1 from the 3-slot RecentToolOutputs window
    for (let r = 4; r <= 7; r += 1) {
      wm.recordToolOutput({
        round: r,
        toolName: "bash",
        commandOrTarget: `ls apps/web/confect/module_${r}`,
        ok: true,
        exitCode: 0,
        prunedOutput: `exit 0\nfile_${r}.ts`,
        rawLineCount: 2,
        keptLineCount: 2
      })
    }

    const compiledBeforeRead = compileZeratulRoundContext({
      memory: wm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 7
    })
    const userBefore = String(compiledBeforeRead.messages[1]?.content ?? "")
    expect(userBefore).toContain("[VerifiedFacts]")
    expect(userBefore).toContain("0 matches")
    expect(userBefore).toContain("useQuery|useMutation")
    expect(userBefore).toContain("PREFER NATIVE READ")
    expect(compiledBeforeRead.craftedContextTokens).toBeLessThanOrEqual(
      HARD_CEILING_CRAFTED_CONTEXT_TOKENS
    )

    // Calling native `read` (recall) clears the bash cat/head nudge
    wm.recall("apps/web/confect/auth.ts", 1, 10, 'export default { providers: [{ type: "customJwt" }] }\n')
    const compiledAfterRead = compileZeratulRoundContext({
      memory: wm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 8
    })
    const userAfter = String(compiledAfterRead.messages[1]?.content ?? "")
    expect(userAfter).not.toContain("PREFER NATIVE READ")
    expect(userAfter).toContain("[RecalledFileSlices]")
  })

  it("steers native grep/glob over recursive bash grep -r/find and detects non-adjacent cross-round duplicate probes (#15108)", () => {
    const wm = new ZeratulWorkingMemory("audit Convex usage in apps/web")
    wm.recordToolOutput({
      round: 1,
      toolName: "bash",
      commandOrTarget: 'grep -rln "convex" --include="*.ts" . 2>/dev/null | head -40',
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\napps/web/convex/schema.ts",
      rawLineCount: 2,
      keptLineCount: 2
    })
    wm.recordToolOutput({
      round: 2,
      toolName: "bash",
      commandOrTarget: "git remote -v",
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\norigin https://github.com/OpenAgentsInc/openagents.git",
      rawLineCount: 2,
      keptLineCount: 2
    })
    wm.recordToolOutput({
      round: 3,
      toolName: "bash",
      commandOrTarget: "ls apps/web/confect",
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\naccounts.impl.ts",
      rawLineCount: 2,
      keptLineCount: 2
    })
    // Non-adjacent repeat of round 2 with leading `cd ~/work/openagents &&` and `| head -2`
    wm.recordToolOutput({
      round: 4,
      toolName: "bash",
      commandOrTarget: "cd ~/work/openagents && git remote -v | head -2",
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\norigin https://github.com/OpenAgentsInc/openagents.git",
      rawLineCount: 2,
      keptLineCount: 2
    })

    const compiled = compileZeratulRoundContext({
      memory: wm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 4
    })
    const userText = String(compiled.messages[1]?.content ?? "")
    expect(userText).toContain("PREFER NATIVE SEARCH")
    expect(userText).toContain("DUPLICATE CALL DETECTED")
    expect(userText).toContain("r2")

    // Calling native `grep` clears PREFER NATIVE SEARCH, and an edit resets prior probe signatures
    wm.recordToolOutput({
      round: 5,
      toolName: "grep",
      commandOrTarget: "convex",
      ok: true,
      prunedOutput: "apps/web/convex/schema.ts",
      rawLineCount: 1,
      keptLineCount: 1
    })
    wm.recordEdit({
      path: "docs/audits/convex-confect-usage.md",
      toolName: "write",
      addedLines: 10,
      removedLines: 0,
      diffSummary: "wrote audit",
      diffExcerpt: "+ # Audit"
    })
    wm.recordToolOutput({
      round: 6,
      toolName: "bash",
      commandOrTarget: "git remote -v",
      ok: true,
      exitCode: 0,
      prunedOutput: "exit 0\norigin https://github.com/OpenAgentsInc/openagents.git",
      rawLineCount: 2,
      keptLineCount: 2
    })
    const compiledAfterEdit = compileZeratulRoundContext({
      memory: wm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 6
    })
    const userAfterEdit = String(compiledAfterEdit.messages[1]?.content ?? "")
    expect(userAfterEdit).not.toContain("PREFER NATIVE SEARCH")
    expect(userAfterEdit).not.toContain("DUPLICATE CALL DETECTED")
  })

  it("tailors #13444 read-only transition cue for audit/documentation goals while preserving 3-round cue for standard code tasks (#15109)", () => {
    const auditWm = new ZeratulWorkingMemory(
      "audit our usage of Convex/Confect and write an audit in docs/audits/ about it"
    )
    for (let i = 0; i < 4; i += 1) {
      auditWm.noteRoundCompleted([{ name: "grep", ok: true, summary: `probe ${i}`, readOnly: true }])
    }
    const atRound4 = compileZeratulRoundContext({
      memory: auditWm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 4
    })
    const textAt4 = String(atRound4.messages[1]?.content ?? "")
    expect(textAt4).not.toContain("TRANSITION CUE (#13444)")
    expect(textAt4).not.toContain("write the solution/script")

    for (let i = 0; i < 2; i += 1) {
      auditWm.noteRoundCompleted([{ name: "grep", ok: true, summary: `probe ${i + 4}`, readOnly: true }])
    }
    const atRound6NoRead = compileZeratulRoundContext({
      memory: auditWm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 6
    })
    const textAt6NoRead = String(atRound6NoRead.messages[1]?.content ?? "")
    expect(textAt6NoRead).toContain("AUDIT TRANSITION CUE")
    expect(textAt6NoRead).toContain("0 recalled source files")
    expect(textAt6NoRead).not.toContain("write the solution/script")

    auditWm.recall("apps/web/confect/auth.ts", 1, 10, "export default {}\n")
    const atRound6WithRead = compileZeratulRoundContext({
      memory: auditWm,
      cwd: "/Users/dev/work/openagents",
      route: "FAST_LOCAL",
      roundIndex: 6
    })
    expect(String(atRound6WithRead.messages[1]?.content ?? "")).toContain("1 recalled source file(s)")

    // Standard code/TB mutation goal STILL fires #13444 at 3 read-only rounds
    const codeWm = new ZeratulWorkingMemory("fix parser bug in /app/parser.py and add tests")
    for (let i = 0; i < 3; i += 1) {
      codeWm.noteRoundCompleted([{ name: "grep", ok: true, summary: `probe ${i}`, readOnly: true }])
    }
    const codeCompiled = compileZeratulRoundContext({
      memory: codeWm,
      cwd: "/app",
      route: "FAST_LOCAL",
      roundIndex: 3
    })
    expect(String(codeCompiled.messages[1]?.content ?? "")).toContain("TRANSITION CUE (#13444)")
  })

  it("catches post-edit stagnation (EditEpoch >= 1): watchdog at >=8 read-only rounds and forced S2 escalation at >=14 rounds (never loops to R150)", async () => {
    const wm = new ZeratulWorkingMemory("Implement /app/tool.py and verify it passes tests.")
    const ctrl = new ZeratulTurnController({
      sessionId: "ses_post_edit_stagnation",
      turnId: "ses_post_edit_stagnation:turn_1",
      turnNumber: 1,
      cwd: process.cwd(),
      prompt: "Implement /app/tool.py and verify it passes tests.",
      memory: wm,
      autoBootZealot: false
    })

    // Simulate R1 edit + R2 low-score verification (2.7%)
    wm.recordEdit({
      path: "tool.py",
      toolName: "write",
      addedLines: 50,
      removedLines: 0,
      diffSummary: "initial write",
      diffExcerpt: "+def run(): pass"
    })
    wm.recordVerification({
      command: "python3 /app/tool.py data/input.txt",
      exitCode: 0,
      prunedOutput: "match 68/2537 = 0.0268",
      rawLineCount: 1,
      keptLineCount: 1
    })
    expect(wm.getLastVerifyScore()).toBeCloseTo(68 / 2537, 4)
    expect(wm.isVerifiedGreen()).toBe(false)

    // Advance 8 read-only probe rounds after the edit -> watchdog pivot fires
    for (let r = 1; r <= 8; r += 1) {
      wm.noteRoundCompleted([{ name: "bash", ok: true, summary: `probe ${r}`, readOnly: true }])
    }
    expect(wm.getRoundsSinceLastMutation()).toBe(8)
    expect(wm.getPostEditStagnationNudge()).toContain("POST-EDIT STAGNATION WATCHDOG")

    // Advance to 14 rounds since last mutation -> forced System-Two escalation fires even with EditEpoch >= 1
    for (let r = 9; r <= 14; r += 1) {
      wm.noteRoundCompleted([{ name: "bash", ok: true, summary: `probe ${r}`, readOnly: true }])
    }
    expect(wm.getRoundsSinceLastMutation()).toBe(14)

    const decision = await Effect.runPromise(
      ctrl.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 14,
        routeDecision: {
          route: "THINK_LOCAL",
          confidence: 0.8,
          recommendedEffort: "low",
          thrashRisk: 0.7,
          latencyMs: 1,
          source: "layer1"
        }
      })
    )
    expect(decision).toBeDefined()
    expect(decision?.trigger).toBe("post_edit_stagnation")
    expect(decision?.reason).toContain("14 rounds elapsed since last target mutation")
  })

  propTest(
    "AttemptedAndFalsified ring buffer persists across >10 rounds beyond the 3-slot RecentToolOutputs cap and renders in crafted context",
    property(gen.int({ min: 11, max: 18 }), (totalRounds) => {
      const wm = new ZeratulWorkingMemory("Fix /app/runner.py and verify output.")
      for (let r = 1; r <= totalRounds; r += 1) {
        wm.recordToolOutput({
          round: r,
          toolName: "bash",
          commandOrTarget: `python3 /tmp/check_${r}.py`,
          ok: true,
          exitCode: 0,
          prunedOutput: `no matches for hypothesis_${r}`,
          rawLineCount: 1,
          keptLineCount: 1
        })
        wm.noteRoundCompleted([{ name: "bash", ok: true, summary: `check_${r}`, readOnly: true }])
      }
      // RecentToolOutputs is strictly capped (<= 4 stored, 3 shown), while AttemptedAndFalsified keeps up to 12!
      expect(wm.getRecentToolOutputs().length).toBeLessThanOrEqual(4)
      const attempted = wm.getAttemptedAndFalsified()
      expect(attempted.length).toBe(Math.min(12, totalRounds))
      // Earlier round well outside the 3-slot RecentToolOutputs window is STILL retained
      const retainedEarlierRound = Math.max(1, totalRounds - 8)
      expect(attempted.some((line) => line.includes(`check_${retainedEarlierRound}.py`))).toBe(true)

      const compiled = compileZeratulRoundContext({
        memory: wm,
        cwd: "/app",
        route: "THINK_LOCAL",
        roundIndex: totalRounds,
        maxCraftedTokens: 4_000
      })
      const contextText = compiled.messages.map((m) => m.content).join("\n")
      expect(contextText).toContain("[AttemptedAndFalsified]")
      expect(contextText).toContain(`check_${retainedEarlierRound}.py`)
    })
  )

  it("day-to-day hybrid proactive routing keeps simple tasks local, routes multi-file forensics to Neon with full read-only contract, routes coupled Coax/TS epics to Carbon, and supports multi-phase escalation", async () => {
    expect(
      classifyDayToDayEscalationTarget(
        "Explain in plain language for a smart high schooler what our Tassadar milestone means without jargon."
      )
    ).toBe("local_fast")
    expect(
      classifyDayToDayEscalationTarget(
        "Run a forensic root-cause analysis of the 3-hour interleaved-vigenere loop across packages/agent/src/psionic-engine/zeratul/controller.ts and apps/psionic-code/src/systemone/zeratulEscalation.ts."
      )
    ).toBe("neon_standard")
    expect(
      classifyDayToDayEscalationTarget(
        "Fix the coupled Coax #authority bug and TypeScript parser bug and run coax mutate plus vitest."
      )
    ).toBe("carbon_deep")

    // Read-only forensics task escalates proactively to Neon after 1 S1 pre-survey step with full answer contract (not < 220 words)
    const wmNeon = new ZeratulWorkingMemory(
      "Investigate why Zeratul looped across packages/agent/src/psionic-engine/zeratul/controller.ts and apps/psionic-code/src/systemone/zeratulEscalation.ts and cite exact root causes."
    )
    const ctrlNeon = new ZeratulTurnController({
      sessionId: "s-daytoday-neon",
      turnId: "t-1",
      turnNumber: 1,
      prompt: wmNeon.getGoalSpec().objective,
      memory: wmNeon
    })
    wmNeon.noteRoundCompleted([{ name: "read", ok: true, summary: "read controller.ts", readOnly: true }])
    const neonDecision = await Effect.runPromise(
      ctrlNeon.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "THINK_LOCAL",
          confidence: 0.72,
          recommendedEffort: "low",
          thrashRisk: 0.2,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true
      })
    )
    expect(neonDecision?.trigger).toBe("proactive_daytoday_neon")
    expect(neonDecision?.recommendedTier).toBe("neon")
    expect(neonDecision?.recommendedEffort).toBe("high")
    expect(neonDecision?.scrubbedBrief).toContain("Return a complete, ready-to-deliver final answer")
    expect(neonDecision?.scrubbedBrief).toContain("PARALLEL TOOL BATCHING")
    expect(neonDecision?.scrubbedBrief).toContain("&&")
    expect(neonDecision?.scrubbedBrief).not.toContain("< 220 words")

    // Coupled Coax #authority + TS epic escalates proactively to Carbon (high)
    const wmCarbon = new ZeratulWorkingMemory(
      "Fix the coupled Coax #authority policy bug and TypeScript client test, verify with coax test and vitest."
    )
    const ctrlCarbon = new ZeratulTurnController({
      sessionId: "s-daytoday-carbon",
      turnId: "t-2",
      turnNumber: 1,
      prompt: wmCarbon.getGoalSpec().objective,
      memory: wmCarbon
    })
    wmCarbon.noteRoundCompleted([{ name: "grep", ok: true, summary: "found coax & ts", readOnly: true }])
    const carbonDecision = await Effect.runPromise(
      ctrlCarbon.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.88,
          recommendedEffort: "high",
          thrashRisk: 0.4,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true
      })
    )
    expect(carbonDecision?.trigger).toBe("proactive_daytoday_carbon")
    expect(carbonDecision?.recommendedTier).toBe("carbon")
    expect(carbonDecision?.recommendedEffort).toBe("high")
    expect(carbonDecision?.scrubbedBrief).toContain("PARALLEL TOOL BATCHING")
    expect(carbonDecision?.scrubbedBrief).toContain("`&&`")

    // Explicit file-targeting mutation task emits the mutation execution contract with parallel batching
    const wmMut = new ZeratulWorkingMemory(
      "Edit packages/agent/src/psionic-engine/zeratul/controller.ts and apps/psionic-code/src/chat/subagent.ts to fix cache forensics and verify tests."
    )
    const ctrlMut = new ZeratulTurnController({
      sessionId: "s-daytoday-mut",
      turnId: "t-mut",
      turnNumber: 1,
      prompt: wmMut.getGoalSpec().objective,
      memory: wmMut
    })
    wmMut.noteRoundCompleted([{ name: "read", ok: true, summary: "read controller.ts", readOnly: true }])
    const mutDecision = await Effect.runPromise(
      ctrlMut.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.9,
          recommendedEffort: "high",
          thrashRisk: 0.3,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true
      })
    )
    expect(mutDecision?.scrubbedBrief).toContain("Complete and verify the Objective")
    expect(mutDecision?.scrubbedBrief).toContain("PARALLEL TOOL BATCHING")
    expect(mutDecision?.scrubbedBrief).toContain("chain dependent shell steps with `&&`")

    // Read-only DAG planning prompt mentioning backticked `coax mutate` must stay non-mutating and route to Neon,
    // and read-only specialist prose mentioning "falls short" or "remaining steps" must still pass through verbatim.
    const wmPlan = new ZeratulWorkingMemory(
      "Read `AGENTS.md` and `apps/psionic-code/package.json`. Design a concrete parallel execution DAG specifying git worktree submodule setup and `coax mutate --changed` verification."
    )
    const ctrlPlan = new ZeratulTurnController({
      sessionId: "s-daytoday-plan",
      turnId: "t-3",
      turnNumber: 1,
      prompt: wmPlan.getGoalSpec().objective,
      memory: wmPlan
    })
    wmPlan.noteRoundCompleted([{ name: "read", ok: true, summary: "read AGENTS.md", readOnly: true }])
    const planDecision = await Effect.runPromise(
      ctrlPlan.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.9,
          recommendedEffort: "high",
          thrashRisk: 0.2,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true
      })
    )
    expect(planDecision?.trigger).toBe("proactive_daytoday_neon")
    expect(planDecision?.recommendedTier).toBe("neon")
    expect(planDecision?.scrubbedBrief).toContain("Read-only analysis, audit, forensics, or planning task")
    await Effect.runPromise(
      ctrlPlan.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput:
          "<subagent_result>## Engineering Spec\nCurrent routing falls short on multi-file audits; remaining steps for rollout are documented below.</subagent_result>",
        summary: "spec complete",
        cloudUsd: 0.14
      })
    )
    const directReport = ctrlPlan.consumeDirectReadOnlySpecialistAnswer()
    expect(directReport).toContain("Current routing falls short on multi-file audits")
  })

  it("keeps core tools permanently attached for KV-prefix caching on plain chat prompts, uses a clean positive prompt without pink-elephant NEVER bandaids, and rejects leaked **Tool Call:** prose", async () => {
    const wmConv = new ZeratulWorkingMemory("make an example table of markdown something")
    const ctrlConv = new ZeratulTurnController({
      sessionId: "s-conv-tools-attached",
      turnId: "t-conv-1",
      turnNumber: 2,
      prompt: wmConv.getGoalSpec().objective,
      memory: wmConv,
      cwd: "/tmp/oa-zeratul-conv-test",
      autoBootZealot: false,
      fetchImpl: (() => Promise.reject(new Error("offline CI test fetch"))) as unknown as typeof fetch
    })
    const prep = await Effect.runPromise(
      ctrlConv.prepareRoundEffect({
        roundIndex: 0,
        availableTools: [
          { name: "read", description: "Read file", parameters: { type: "object", properties: {} } },
          { name: "write", description: "Write file", parameters: { type: "object", properties: {} } },
          { name: "bash", description: "Run shell", parameters: { type: "object", properties: {} } }
        ]
      })
    )
    // Tools stay attached (never stripped via brittle keyword regexes) so KV prefix stays 100% cached
    expect(prep.selectedTools.map((t) => t.name)).toEqual(["read", "write", "bash"])
    expect(prep.compiled.systemPrompt).toContain("reply directly in markdown without calling tools")
    expect(prep.compiled.systemPrompt).not.toContain("**Tool Call:")
    expect(prep.compiled.systemPrompt).not.toContain("1-WL")
    expect(prep.compiled.systemPrompt).not.toContain("FreeCAD")

    const spillVerdict = await Effect.runPromise(
      verifyTurnCompletionEffect({
        goalPrompt: "make an example table of markdown something",
        assistantText:
          'I will write it.\n\n**Tool Call: write**\n```json\n{"content":"# Table","path":"/tmp/t.md"}\n```',
        editCount: 0,
        hasUnverifiedEdits: false
      })
    )
    expect(spillVerdict.allowStop).toBe(false)
    expect(spillVerdict.label).toBe("REJECT_PREMATURE")
  })

  it("uses ZERATUL_BARE_SYSTEM_DIRECTIVE when 0 tools are enabled (Bare mode), skips $HOME repo scans, and never loops on REJECT_PREMATURE", async () => {
    // 1) Never walk $HOME or non-project directories (prevents leaking unrelated ~/emsdk-ue retrieval noise)
    expect(discoverWorkspaceCandidateSkeletons(os.homedir(), [], 24)).toEqual([])

    const emptyTmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-non-project-"))
    try {
      fs.writeFileSync(path.join(emptyTmp, "random.ts"), "export const x = 1\n", "utf8")
      expect(discoverWorkspaceCandidateSkeletons(emptyTmp, [], 24)).toEqual([])
      fs.writeFileSync(path.join(emptyTmp, "package.json"), '{"name":"real-proj"}\n', "utf8")
      expect(discoverWorkspaceCandidateSkeletons(emptyTmp, [], 24).length).toBeGreaterThanOrEqual(1)
    } finally {
      fs.rmSync(emptyTmp, { recursive: true, force: true })
    }

    // 2) Bare mode (availableTools: []): truthful weights-only prompt, no fake tool promises, no stop-gate retry loop
    const wmBare = new ZeratulWorkingMemory("what plugins do u have enabled")
    const ctrlBare = new ZeratulTurnController({
      sessionId: "s-bare-mode",
      turnId: "t-bare-1",
      turnNumber: 1,
      prompt: wmBare.getGoalSpec().objective,
      memory: wmBare,
      cwd: os.homedir()
    })
    const prepBare = await Effect.runPromise(
      ctrlBare.prepareRoundEffect({
        roundIndex: 0,
        availableTools: []
      })
    )
    expect(prepBare.selectedTools).toEqual([])
    expect(prepBare.compiled.systemPrompt).toContain(ZERATUL_BARE_SYSTEM_DIRECTIVE)
    expect(prepBare.compiled.systemPrompt).not.toContain("native tools (`read`")
    expect(String(prepBare.compiled.messages[1]?.content ?? "")).not.toContain("[RankedCandidateEvidence]")

    const stopBare = await Effect.runPromise(
      ctrlBare.checkStopCompletionEffect({
        assistantText: "Bare mode has all plugins and tools disabled. Enable plugins in the sidebar to inspect config.",
        roundIndex: 0,
        maxRounds: 8
      })
    )
    expect(stopBare.allowStop).toBe(true)

    // 3) Bare mode with on-demand manage_plugins discovered: uses truthful plugin-discovery directive, skips repo walks, and preserves manage_plugins even when > 8 tools exist
    const managePluginsWire = {
      name: ON_DEMAND_PLUGIN_TOOL_NAME,
      description: "Inspect or enable plugins.",
      parameters: {
        type: "object" as const,
        properties: { action: { type: "string" as const } },
        required: ["action"]
      }
    }
    const wmPlug = new ZeratulWorkingMemory("what plugins do you have available?")
    const ctrlPlug = new ZeratulTurnController({
      sessionId: "s-bare-plug",
      turnId: "t-bare-plug-1",
      turnNumber: 1,
      prompt: wmPlug.getGoalSpec().objective,
      memory: wmPlug,
      cwd: os.homedir()
    })
    const prepPlug = await Effect.runPromise(
      ctrlPlug.prepareRoundEffect({
        roundIndex: 0,
        availableTools: [managePluginsWire]
      })
    )
    expect(prepPlug.selectedTools.map((t) => t.name)).toEqual([ON_DEMAND_PLUGIN_TOOL_NAME])
    expect(prepPlug.compiled.systemPrompt).toContain(ZERATUL_BARE_PLUGIN_DISCOVERY_DIRECTIVE)
    expect(prepPlug.compiled.systemPrompt).not.toContain("native tools (`read`")

    const stopPlug = await Effect.runPromise(
      ctrlPlug.checkStopCompletionEffect({
        assistantText: "Enabled psionic/core-filesystem.",
        roundIndex: 1,
        maxRounds: 8
      })
    )
    expect(stopPlug.allowStop).toBe(true)

    // Preserved even when > 8 tools are active on the wire
    const manyTools = [
      ...["read", "grep", "glob", "edit", "write", "bash", "exec_vm", "web_fetch", "list", "extra_tool"].map(
        (name) => ({ name, description: name, parameters: { type: "object" as const, properties: {} } })
      ),
      managePluginsWire
    ]
    const phasePicked = selectToolsForZeratulPhase(manyTools, { route: "FAST_LOCAL" })
    expect(phasePicked.map((t) => t.name)).toContain(ON_DEMAND_PLUGIN_TOOL_NAME)

    // 4) manage_plugins actions (list vs reset_defaults) keep distinct commandOrTarget keys
    //    and preserve full compact catalog output without colliding in RecentToolOutputs
    await Effect.runPromise(
      ctrlPlug.ingestToolRoundEffect([
        {
          toolName: ON_DEMAND_PLUGIN_TOOL_NAME,
          rawArgs: JSON.stringify({ action: "list" }),
          ok: true,
          preview: "0/33 plugins enabled (Bare mode)",
          output: JSON.stringify({
            ok: true,
            action: "list",
            bareModelMode: true,
            enabledPluginIds: [],
            disabledDefaultPluginIds: ["psionic/core-filesystem", "psionic/core-shell"]
          })
        }
      ])
    )
    await Effect.runPromise(
      ctrlPlug.ingestToolRoundEffect([
        {
          toolName: ON_DEMAND_PLUGIN_TOOL_NAME,
          rawArgs: JSON.stringify({ action: "reset_defaults" }),
          ok: true,
          preview: "Restored default plugins (21 enabled)",
          output: JSON.stringify({
            ok: true,
            action: "reset_defaults",
            bareModelMode: false,
            enabledPluginIds: ["psionic/core-filesystem", "psionic/core-shell"]
          })
        }
      ])
    )
    const recordedTargets = ctrlPlug.memory
      .getRecentToolOutputs()
      .map((r) => r.commandOrTarget)
    expect(recordedTargets).toContain("manage_plugins:list")
    expect(recordedTargets).toContain("manage_plugins:reset_defaults")
  })

  it("preserves up to 4 x 1,200-char S1 tool outputs, [Inspected Files So Far], positive cross-file read-only S2 contract, and verbatim directReadOnlySpecialistAnswer (#15161)", async () => {
    const offlineFetch = (() =>
      Promise.reject(new Error("offline CI test fetch"))) as unknown as typeof fetch
    const readOnlyPrompt =
      "Read-only audit of packages/agent/src/alpha.ts and packages/agent/src/beta.ts (do not modify any files): 1. Verify constants across sibling modules and test files. 2. Report exact counts and negative findings."
    const wmRo = new ZeratulWorkingMemory(readOnlyPrompt)
    const linesA = Array.from({ length: 120 }, (_, i) => `export const lineA_${i + 1} = ${i + 1}`).join("\n")
    const linesB = Array.from({ length: 90 }, (_, i) => `export const lineB_${i + 1} = ${i + 1}`).join("\n")

    // Recall overlapping + disjoint slices across rounds and verify deduplicated coalesced summary
    wmRo.recall("packages/agent/src/alpha.ts", 1, 20, linesA)
    wmRo.recall("./packages/agent/src/alpha.ts", 15, 30, linesA)
    wmRo.recall("packages/agent/src/alpha.ts", 50, 80, linesA)
    wmRo.noteRoundCompleted([{ name: "read", ok: true, summary: "read packages/agent/src/alpha.ts", readOnly: true }])
    wmRo.recall("packages/agent/src/beta.ts", 10, 40, linesB)

    const summary = wmRo.getInspectedFileSummary(8)
    expect(summary).toEqual([
      "- packages/agent/src/beta.ts (lines 10-40 of 90)",
      "- packages/agent/src/alpha.ts (lines 1-30, 50-80 of 120)"
    ])
    expect(wmRo.getInspectedFileSummary(1)).toEqual(["- packages/agent/src/beta.ts (lines 10-40 of 90)"])
    expect(wmRo.getInspectedFileSummary(0)).toEqual([])

    // Record 4 distinct read-only tool outputs, each > 1,100 chars (well past the legacy 600-char cap)
    const markers = ["MARKER_ONE_1150", "MARKER_TWO_1150", "MARKER_THREE_1150", "MARKER_FOUR_1150"]
    for (let idx = 0; idx < markers.length; idx += 1) {
      const payload = `${"x".repeat(900)}${markers[idx]}${"y".repeat(400)}`
      wmRo.recordToolOutput({
        round: idx + 1,
        toolName: "grep",
        commandOrTarget: `pattern_${idx + 1}`,
        ok: true,
        prunedOutput: payload,
        rawLineCount: 1,
        keptLineCount: 1
      })
    }

    const ctrlRo = new ZeratulTurnController({
      sessionId: "s-ro-s2-handoff",
      turnId: "t-ro-1",
      turnNumber: 1,
      prompt: readOnlyPrompt,
      memory: wmRo,
      cwd: "/tmp/oa-zeratul-ro-handoff",
      autoBootZealot: false,
      fetchImpl: offlineFetch
    })
    const roDecision = await Effect.runPromise(
      ctrlRo.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.9,
          recommendedEffort: "high",
          thrashRisk: 0.1,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true
      })
    )
    expect(roDecision).toBeDefined()
    const brief = roDecision!.scrubbedBrief
    expect(brief).toContain("[Inspected Files So Far]")
    expect(brief).toContain("- packages/agent/src/beta.ts (lines 10-40 of 90)")
    expect(brief).toContain("- packages/agent/src/alpha.ts (lines 1-30, 50-80 of 120)")
    for (const marker of markers) {
      expect(brief).toContain(marker)
    }
    // Verify each read-only output is capped at 1,200 chars (payload is 900 + ~16 + 400 > 1,300)
    expect(brief).not.toContain("y".repeat(350))

    // Positive read-only execution contract: cross-file traversal + explicit zero/negative phrasing, zero negative rules
    const contractSection = brief.slice(brief.indexOf("[Execution Contract]"))
    expect(contractSection).toContain("following cross-file method definitions or sibling modules only when a queried threshold or invariant is defined outside the listed files")
    expect(contractSection).toContain("every verbatim numeric count/threshold")
    expect(contractSection).toContain("writing zero counts immediately before the queried noun or symbol")
    expect(contractSection).toContain("stating negative findings in full subject-negation form")
    expect(contractSection).not.toMatch(/\b(?:NEVER|do\s+NOT|DO\s+NOT|STOP)\b/)

    // Mutation tasks stay bounded at 2 recent outputs capped at 800 chars each
    const mutPrompt = "Fix the parser bug in packages/agent/src/alpha.ts and run tests."
    const wmMut = new ZeratulWorkingMemory(mutPrompt)
    for (let idx = 0; idx < 4; idx += 1) {
      wmMut.recordToolOutput({
        round: idx + 1,
        toolName: "bash",
        commandOrTarget: `check_${idx + 1}`,
        ok: true,
        prunedOutput: `${"a".repeat(700)}MUT_M${idx + 1}${"b".repeat(250)}TAIL_M${idx + 1}`,
        rawLineCount: 1,
        keptLineCount: 1
      })
    }
    wmMut.noteRoundCompleted([{ name: "bash", ok: true, summary: "check", readOnly: true }])
    const ctrlMut = new ZeratulTurnController({
      sessionId: "s-mut-s2-handoff",
      turnId: "t-mut-1",
      turnNumber: 1,
      prompt: mutPrompt,
      memory: wmMut,
      cwd: "/tmp/oa-zeratul-mut-handoff",
      autoBootZealot: false,
      fetchImpl: offlineFetch
    })
    const mutDecision = await Effect.runPromise(
      ctrlMut.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 6,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.92,
          recommendedEffort: "high",
          thrashRisk: 0.2,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: false
      })
    )
    expect(mutDecision).toBeDefined()
    expect(mutDecision!.scrubbedBrief).not.toContain("MUT_M1")
    expect(mutDecision!.scrubbedBrief).not.toContain("MUT_M2")
    expect(mutDecision!.scrubbedBrief).toContain("MUT_M3")
    expect(mutDecision!.scrubbedBrief).toContain("MUT_M4")
    expect(mutDecision!.scrubbedBrief).not.toContain("TAIL_M4")

    // directReadOnlySpecialistAnswer passes through verbatim on completed read-only escalations
    const verbatimAnswer =
      "## Verified Audit\n1. `src/alpha.ts:15` defines `lineA_15 = 15`.\n2. Observed 0 deprecated hooks; `legacyModule` is not imported by `src/beta.ts`."
    await Effect.runPromise(
      ctrlRo.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput: `<subagent_result id="sub-1" model="google/gemini-4-neon">\n${verbatimAnswer}\n</subagent_result>`,
        summary: "audit complete",
        cloudUsd: 0.09
      })
    )
    expect(ctrlRo.consumeDirectReadOnlySpecialistAnswer()).toBe(verbatimAnswer)
    expect(ctrlRo.consumeDirectReadOnlySpecialistAnswer()).toBeUndefined()

    // Genuine truncation markers keep directReadOnlySpecialistAnswer unset
    await Effect.runPromise(
      ctrlRo.recordSystem2EscalationOutcomeEffect({
        ok: true,
        rawOutput:
          "<subagent_result>Stopped after reaching 80 tool turns with partial findings only.</subagent_result>",
        summary: "truncated",
        cloudUsd: 0.12
      })
    )
    expect(ctrlRo.consumeDirectReadOnlySpecialistAnswer()).toBeUndefined()
  })
})
