import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { BUILTIN_COMMAND_HANDLERS } from "../src/chat/commandRegistry.ts"
import { estimateHistoryTokens, repairToolPairInvariants } from "../src/chat/compaction.ts"
import type { ChatEndpoint, ChatMessage } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import {
  CROCKFORD_BASE32,
  MAX_LEDGER_TOUCHED_FILES,
  MAX_NOTE_CHARS,
  MAX_TOOLS_PER_SUBCELL,
  OPEN_CELL_CHARS,
  SMOLSCAN_LEDGER_OPEN_TAG,
  assembleSmolscanCompactedHistory,
  buildDeterministicSessionLedger,
  parseCompactCommandArgs,
  parseSmolscanKeepMarks,
  partitionHistoryIntoSmolscanCells,
  requestSmolscanMarks,
  runSmolscanCompaction,
  type SmolscanKeepMark
} from "../src/chat/smolscanCompaction.ts"

const LOCAL_TEST_ENDPOINT: ChatEndpoint = {
  provider: "openai",
  model: "psionic-qwen4-35b-a3b",
  baseUrl: "http://127.0.0.1:8093/v1",
  protocol: "openai"
}

function assertStrictToolPairInvariants(messages: ReadonlyArray<ChatMessage>): void {
  const repaired = repairToolPairInvariants(messages)
  expect(repaired.length).toBe(messages.length)

  let idx = 0
  while (idx < messages.length) {
    const msg = messages[idx]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const expectedIds = msg.toolCalls.map((tc) => tc.id)
      const actualToolMsgs: Array<ChatMessage> = []
      let j = idx + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        actualToolMsgs.push(messages[j]!)
        j += 1
      }
      expect(actualToolMsgs.map((t) => t.toolCallId)).toEqual(expectedIds)
      idx = j
      continue
    }
    expect(msg.role).not.toBe("tool")
    idx += 1
  }
}

describe("OMP-06 (#14889) — Smolscan Keep-Mark Semantic Compaction & Deterministic Ledger", () => {
  it("partitions small turns as single cells, splits >10K-char or >20-tool turns into dialogue + tools sub-cells, and excludes the verbatim active turn", () => {
    const history: Array<ChatMessage> = [
      // Turn 1: small turn (<= 10_000 chars, 1 tool call)
      { role: "user", content: "Turn 1: check git status for #14856" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "t1_c1", name: "bash", arguments: '{"command":"git status --short"}' }]
      },
      { role: "tool", toolCallId: "t1_c1", toolName: "bash", content: "M src/index.ts\n[exit 0 in 18ms]" },
      { role: "assistant", content: "Clean working tree except src/index.ts." },

      // Turn 2: large tool burst (26 tool calls across 26 atomic rounds -> must split > 20 tools)
      { role: "user", content: "Turn 2: audit 26 modules in packages/agent" },
      ...Array.from({ length: 26 }, (_, i): ReadonlyArray<ChatMessage> => [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: `t2_c${i}`,
              name: "read",
              arguments: JSON.stringify({ file_path: `packages/agent/src/mod_${i}.ts` })
            }
          ]
        },
        {
          role: "tool",
          toolCallId: `t2_c${i}`,
          toolName: "read",
          content: `export const mod_${i} = ${i}\n${"// detail line\n".repeat(30)}`
        }
      ]).flat(),
      { role: "assistant", content: "Audited all 26 modules cleanly." },

      // Turn 3: latest active turn (must be excluded from marking and preserved verbatim)
      { role: "user", content: "Turn 3 ACTIVE: implement final fix for #14889 without dropping state" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "t3_active_1",
            name: "edit",
            arguments: '{"file_path":"apps/psionic-code/src/chat/smolscanCompaction.ts","oldString":"a","newString":"b"}'
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "t3_active_1",
        toolName: "edit",
        content: "Edited apps/psionic-code/src/chat/smolscanCompaction.ts"
      }
    ]

    const partition = partitionHistoryIntoSmolscanCells(history, { seed: 42 })
    expect(partition.userTurnCount).toBe(3)

    // Active Turn 3 (3 messages) is excluded from markable cells and preserved verbatim.
    expect(partition.activeTurnMessages).toEqual(history.slice(-3))
    expect(
      partition.cells.some((c) =>
        c.messages.some((m) => m.content.includes("Turn 3 ACTIVE"))
      )
    ).toBe(false)

    // Turn 1 is 1 `"turn"` cell.
    const turn1Cells = partition.cells.filter((c) => c.turnIndex === 1)
    expect(turn1Cells).toHaveLength(1)
    expect(turn1Cells[0]!.kind).toBe("turn")
    expect(turn1Cells[0]!.chars).toBeLessThanOrEqual(OPEN_CELL_CHARS)

    // Turn 2 is split into `"dialogue"` + multiple `"tools"` sub-cells each <= 20 tool records.
    const turn2Cells = partition.cells.filter((c) => c.turnIndex === 2)
    expect(turn2Cells.length).toBeGreaterThanOrEqual(4) // opening dialogue + >=2 tools sub-cells + closing dialogue
    expect(turn2Cells.some((c) => c.kind === "dialogue")).toBe(true)
    const turn2ToolCells = turn2Cells.filter((c) => c.kind === "tools")
    expect(turn2ToolCells.length).toBeGreaterThanOrEqual(2)
    for (const tc of turn2ToolCells) {
      expect(tc.toolRecordCount).toBeLessThanOrEqual(MAX_TOOLS_PER_SUBCELL)
      assertStrictToolPairInvariants(tc.messages)
    }

    // All keys are unique 6-char Crockford base32 strings.
    const keys = partition.cells.map((c) => c.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys) {
      expect(key).toHaveLength(6)
      for (const ch of key) {
        expect(CROCKFORD_BASE32.includes(ch)).toBe(true)
      }
    }
  })

  it("compacts a >100K-token multi-turn session to <= 40K tokens while retaining 100% of touched files, command pass/fail outcomes, issue numbers, recovery paths, and the verbatim active turn", async () => {
    const touchedFiles = [
      "apps/psionic-code/src/chat/compaction.ts",
      "apps/psionic-code/src/chat/compactionCoordinator.ts",
      "apps/psionic-code/src/chat/smolscanCompaction.ts",
      "apps/psionic-code/src/chat/contextNotes.ts",
      "apps/psionic-code/src/chat/stallWatchdog.ts",
      "apps/psionic-code/src/chat/ttsrRules.ts",
      "apps/psionic-code/src/chat/turnLoop.ts",
      "apps/psionic-code/src/chat/commandRegistry.ts",
      "apps/psionic-code/src/contracts/command.ts",
      "packages/agent/src/tools/workspace/hashline.ts",
      "packages/agent/src/tools/workspace/fileTools.ts",
      "packages/agent/src/sandbox/hostShellSandbox.ts"
    ]

    const commands = [
      {
        cmd: "pnpm --dir apps/psionic-code check",
        out: "Checked TypeScript project cleanly in 1.38s\n[exit 0]"
      },
      {
        cmd: "pnpm vitest run apps/psionic-code/tests/stall-watchdog.test.ts",
        out: "FAIL apps/psionic-code/tests/stall-watchdog.test.ts > threshold check\nAssertionError: expected 2 to equal 3\nDuration 640ms\nexit code 1"
      },
      {
        cmd: "pnpm --dir apps/psionic-code test:local",
        out: "Test Files  156 passed (156)\nDuration 14.2s\nexit code 0"
      },
      {
        cmd: "git status --short",
        out: "M apps/psionic-code/src/chat/smolscanCompaction.ts\n(24ms)\nexit code 0"
      },
      {
        cmd: "gh issue view 14856",
        out: "Issue #14856 details linked to #14866 and epic #14891\n(310ms)\nexit code 0"
      }
    ]

    const history: Array<ChatMessage> = []
    // Build 8 historical turns totaling > 105,000 conservative tokens (~340,000+ chars).
    for (let turn = 1; turn <= 8; turn++) {
      history.push({
        role: "user",
        content: `Turn ${turn}: investigate #14856, #14866, and #14889 step ${turn}`
      })

      const fileA = touchedFiles[(turn * 2 - 2) % touchedFiles.length]!
      const fileB = touchedFiles[(turn * 2 - 1) % touchedFiles.length]!
      const bigReadBody = `// File ${fileA} turn ${turn}\n` + "const payloadLine = '0123456789abcdef0123456789abcdef0123456789abcdef';\n".repeat(420)

      history.push(
        {
          role: "assistant",
          content: `Inspecting ${fileA} and editing ${fileB} in turn ${turn}.`,
          toolCalls: [
            { id: `u${turn}_r1`, name: "read", arguments: JSON.stringify({ file_path: fileA }) },
            {
              id: `u${turn}_e1`,
              name: turn % 3 === 0 ? "write" : "edit",
              arguments: JSON.stringify({ file_path: fileB, oldString: "old", newString: "new" })
            }
          ]
        },
        {
          role: "tool",
          toolCallId: `u${turn}_r1`,
          toolName: "read",
          content:
            turn === 2
              ? `<persisted-output>\nOutput too large (48.0KB). Full output saved to: /tmp/psionic-code-spill-demo/read-u2.txt\nPreview:\n${bigReadBody}\n</persisted-output>`
              : bigReadBody
        },
        {
          role: "tool",
          toolCallId: `u${turn}_e1`,
          toolName: turn % 3 === 0 ? "write" : "edit",
          content: `Updated ${fileB}\n` + "diff context line with verbose surrounding output 1234567890\n".repeat(320)
        }
      )

      if (turn <= commands.length) {
        const c = commands[turn - 1]!
        history.push(
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: `u${turn}_cmd`, name: "bash", arguments: JSON.stringify({ command: c.cmd }) }
            ]
          },
          {
            role: "tool",
            toolCallId: `u${turn}_cmd`,
            toolName: "bash",
            content: `${c.out}\n${"verbose runner trace line 0123456789abcdef\n".repeat(180)}`
          }
        )
      }

      history.push({
        role: "assistant",
        content: `Completed turn ${turn} milestone for #14889.`
      })
    }

    // Unresolved error on a distinct file in Turn 8 so we also verify unresolved error capture.
    history.push(
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "u8_unresolved",
            name: "edit",
            arguments: '{"file_path":"apps/psionic-code/src/chat/missingAnchor.ts","oldString":"x","newString":"y"}'
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "u8_unresolved",
        toolName: "edit",
        content: "Error: Stale Hashline anchor 19#f2 in apps/psionic-code/src/chat/missingAnchor.ts"
      }
    )

    // Verbatim Active Turn 9
    const activeTurn: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: "ACTIVE TURN 9: finish wiring /compact smolscan for #14889 and run verify:purity"
      },
      {
        role: "assistant",
        content: "Wiring /compact [shake|smolscan] right now.",
        toolCalls: [
          {
            id: "active_t9_read",
            name: "read",
            arguments: '{"file_path":"apps/psionic-code/src/chat/commandRegistry.ts"}'
          }
        ]
      },
      {
        role: "tool",
        toolCallId: "active_t9_read",
        toolName: "read",
        content: "1430#a1 |   compact: (args) => {"
      }
    ]
    history.push(...activeTurn)

    const beforeTokens = estimateHistoryTokens(history)
    expect(beforeTokens).toBeGreaterThanOrEqual(100_000)

    const result = await Effect.runPromise(
      runSmolscanCompaction(history, {
        focus: "wire smolscan compaction and pass verify:purity",
        contextWindowTokens: 128_000,
        transcriptPath: "/tmp/sessions/sess_omp06.jsonl",
        spillDir: "/tmp/psionic-code-spill-demo",
        seed: 7,
        markCaller: ({ cells }) => {
          // Keep most recent cell verbatim, annotate two earlier cells, drop noisy exploration.
          const last = cells[cells.length - 1]
          const first = cells[0]
          const mid = cells[Math.floor(cells.length / 2)]
          return [
            first ? `${first.key}="Initial baseline checked git status and #14856 scope."` : "",
            mid ? `${mid.key}="Verified local suite passed 156/156 in 14.2s after watchdog fix."` : "",
            last ? `${last.key}` : ""
          ]
            .filter(Boolean)
            .join("\n")
        }
      })
    )

    expect(result.driverUsed).toBe("smolscan")
    expect(result.fallback).toBe(false)
    expect(result.usedModel).toBe(true)
    expect(result.beforeTokens).toBeGreaterThanOrEqual(100_000)
    expect(result.afterTokens).toBeLessThanOrEqual(40_000)
    assertStrictToolPairInvariants(result.compactedMessages)

    const joined = result.compactedMessages.map((m) => m.content).join("\n")
    expect(joined).toContain(SMOLSCAN_LEDGER_OPEN_TAG)

    // 100% of touched files retained
    for (const filePath of [...touchedFiles, "apps/psionic-code/src/chat/missingAnchor.ts"]) {
      expect(joined).toContain(filePath)
    }

    // 100% of verification & git commands + pass/fail outcomes + durations retained
    expect(joined).toContain("[PASS exit=0 duration=1.38s] `pnpm --dir apps/psionic-code check`")
    expect(joined).toContain(
      "[FAIL exit=1 duration=640ms] `pnpm vitest run apps/psionic-code/tests/stall-watchdog.test.ts`"
    )
    expect(joined).toContain("[PASS exit=0 duration=14.2s] `pnpm --dir apps/psionic-code test:local`")
    expect(joined).toContain("[PASS exit=0 duration=24ms] `git status --short`")
    expect(joined).toContain("[PASS exit=0 duration=310ms] `gh issue view 14856`")

    // 100% of issue numbers retained
    expect(joined).toContain("#14856")
    expect(joined).toContain("#14866")
    expect(joined).toContain("#14889")
    expect(joined).toContain("#14891")

    // Unresolved error + recovery pointers retained
    expect(joined).toContain("Stale Hashline anchor 19#f2")
    expect(joined).toContain("/tmp/sessions/sess_omp06.jsonl")
    expect(joined).toContain("/tmp/psionic-code-spill-demo")
    expect(joined).toContain("/tmp/psionic-code-spill-demo/read-u2.txt")

    // Verbatim active turn preserved byte-for-byte at the tail
    expect(result.compactedMessages.slice(-activeTurn.length)).toEqual(activeTurn)
  })

  it("deduplicates touched files and caps deterministic ledger at MAX_LEDGER_TOUCHED_FILES = 80 while prioritizing edited/written files", () => {
    const msgs: Array<ChatMessage> = []
    for (let i = 0; i < 92; i++) {
      const isMutated = i >= 80
      const toolName = isMutated ? "edit" : "read"
      const filePath = `src/module_${String(i).padStart(3, "0")}.ts`
      msgs.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `f_${i}`, name: toolName, arguments: JSON.stringify({ file_path: filePath }) }]
        },
        { role: "tool", toolCallId: `f_${i}`, toolName, content: "ok" }
      )
    }
    const ledger = buildDeterministicSessionLedger(msgs)
    expect(ledger.totalTouchedFilesCount).toBe(92)
    expect(ledger.touchedFiles).toHaveLength(MAX_LEDGER_TOUCHED_FILES)
    // All 12 edited files (80..91) are prioritized into the 80-file ledger.
    for (let i = 80; i < 92; i++) {
      const expected = `src/module_${String(i).padStart(3, "0")}.ts`
      expect(ledger.touchedFiles.some((f) => f.path === expected && f.actions.includes("edit"))).toBe(
        true
      )
    }
  })

  it("parses partial/truncated keep-mark responses cleanly (enforcing MAX_NOTE_CHARS = 1600) and falls back seamlessly to shake on total auxiliary failure", async () => {
    const history: Array<ChatMessage> = [
      { role: "user", content: "Turn 1: check config #14889" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "p1", name: "read", arguments: '{"file_path":"src/config.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "p1",
        toolName: "read",
        content: "export const cfg = 1\n" + "// filler\n".repeat(400)
      },
      { role: "user", content: "Turn 2: inspect router" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "p2", name: "read", arguments: '{"file_path":"src/router.ts"}' }]
      },
      {
        role: "tool",
        toolCallId: "p2",
        toolName: "read",
        content: "export const route = 2\n" + "// filler\n".repeat(400)
      },
      { role: "user", content: "Turn 3 active: finalize" },
      { role: "assistant", content: "Ready." }
    ]

    const partition = partitionHistoryIntoSmolscanCells(history, { seed: 99 })
    expect(partition.cells.length).toBeGreaterThanOrEqual(2)
    const k0 = partition.cells[0]!.key
    const k1 = partition.cells[1]!.key

    // 1. Direct parser check: Crockford O/I/L normalization, unknown keys ignored, >1600 note capped, truncated EOF quote preserved
    const overlongNote = "X".repeat(2_200)
    const rawTruncated = [
      "<think>selecting high-value cells...</think>",
      "```text",
      k0.toUpperCase(),
      `zzzzzz="unknown key ignored"`,
      `${k1}="${overlongNote}`, // Deliberately truncated mid-quote at EOF without closing `"`!
    ].join("\n")

    const parsed = parseSmolscanKeepMarks(
      rawTruncated,
      new Set(partition.cells.map((c) => c.key))
    )
    expect(parsed.get(k0)).toEqual({ key: k0, action: "keep_verbatim" })
    const k1Mark = parsed.get(k1)
    expect(k1Mark?.action).toBe("keep_note")
    if (k1Mark?.action === "keep_note") {
      expect(k1Mark.note.length).toBe(MAX_NOTE_CHARS)
    }

    // 2. End-to-end truncated auxiliary response still assembles a valid compacted history
    const partialRes = await Effect.runPromise(
      runSmolscanCompaction(history, {
        seed: 99,
        markCaller: () => `${k0}\n${k1}="Truncated mid-sentence note about src/router.ts without closing quote`
      })
    )
    expect(partialRes.driverUsed).toBe("smolscan")
    expect(partialRes.fallback).toBe(false)
    expect(partialRes.cellsKeptVerbatim).toBe(1)
    expect(partialRes.cellsNoted).toBe(1)
    assertStrictToolPairInvariants(partialRes.compactedMessages)
    const partialJoined = partialRes.compactedMessages.map((m) => m.content).join("\n")
    expect(partialJoined).toContain("Truncated mid-sentence note about src/router.ts")
    expect(partialRes.compactedMessages.slice(-2)).toEqual(history.slice(-2))

    // 3. Total auxiliary failure (thrown error / HTTP 503 / timeout) falls back seamlessly to deterministic `shake`
    const fallbackRes = await Effect.runPromise(
      runSmolscanCompaction(history, {
        seed: 99,
        targetTokens: 1_200,
        markCaller: async () => {
          throw new Error("Simulated HTTP 503 Service Unavailable")
        }
      })
    )
    expect(fallbackRes.driverUsed).toBe("shake_fallback")
    expect(fallbackRes.fallback).toBe(true)
    expect(fallbackRes.afterTokens).toBeLessThan(fallbackRes.beforeTokens)
    assertStrictToolPairInvariants(fallbackRes.compactedMessages)
  })

  propTest(
    "Tear PBT: repairToolPairInvariants and verbatim active-turn preservation hold across every random subset of kept/noted/dropped cells and budget pressures",
    property(
      gen.tuple(
        gen.array(
          gen.tuple(
            gen.int({ min: 0, max: 5 }), // tool rounds in turn
            gen.int({ min: 1, max: 3 }), // toolCalls per round
            gen.bool(), // include immune <invoked_skills> message
            gen.int({ min: 40, max: 600 }) // payload repeat size
          ),
          { minLength: 2, maxLength: 6 }
        ),
        gen.array(gen.int({ min: 0, max: 2 }), { minLength: 1, maxLength: 32 }), // 0=drop, 1=verbatim, 2=note
        gen.int({ min: 600, max: 25_000 }) // targetTokens budget
      ),
      ([turnSpecs, markChoices, targetTokens]) => {
        const history: Array<ChatMessage> = []
        turnSpecs.forEach(([roundCount, callsPerRound, hasImmune, payloadSize], tIdx) => {
          history.push({
            role: "user",
            content: `Turn ${tIdx + 1} prompt for #${14800 + tIdx}`
          })
          if (hasImmune && tIdx === 0) {
            history.push({
              role: "user",
              content: `<invoked_skills>\n<skill name="verify">Run check before push</skill>\n</invoked_skills>`
            })
          }
          for (let r = 0; r < roundCount; r++) {
            const toolCalls = Array.from({ length: callsPerRound }, (_, c) => ({
              id: `tc_${tIdx}_${r}_${c}`,
              name: c % 2 === 0 ? "read" : "bash",
              arguments:
                c % 2 === 0
                  ? JSON.stringify({ file_path: `src/f_${tIdx}_${r}_${c}.ts` })
                  : JSON.stringify({ command: "pnpm check" })
            }))
            history.push({
              role: "assistant",
              content: r === 0 ? `Executing round ${r}` : "",
              toolCalls
            })
            for (const tc of toolCalls) {
              history.push({
                role: "tool",
                toolCallId: tc.id,
                toolName: tc.name,
                content: `Result for ${tc.id}: ${"x".repeat(payloadSize)}`
              })
            }
          }
          history.push({
            role: "assistant",
            content: `Turn ${tIdx + 1} summary.`
          })
        })

        const partition = partitionHistoryIntoSmolscanCells(history, { seed: 12345 })
        const ledger = buildDeterministicSessionLedger(history)
        const marks = new Map<string, SmolscanKeepMark>()

        partition.cells.forEach((cell, idx) => {
          const choice = markChoices[idx % markChoices.length]!
          if (choice === 1) {
            marks.set(cell.key, { key: cell.key, action: "keep_verbatim" })
          } else if (choice === 2) {
            marks.set(cell.key, {
              key: cell.key,
              action: "keep_note",
              note: `Distilled note for ${cell.key}`
            })
          }
        })

        const assembled = assembleSmolscanCompactedHistory({
          history,
          partition,
          ledger,
          marks,
          targetTokens
        })

        assertStrictToolPairInvariants(assembled.compactedMessages)

        // Active turn at the tail is always preserved verbatim.
        expect(
          assembled.compactedMessages.slice(-partition.activeTurnMessages.length)
        ).toEqual(partition.activeTurnMessages)

        // Immune `<invoked_skills>` block is never dropped.
        if (history.some((m) => m.content.includes("<invoked_skills>"))) {
          expect(
            assembled.compactedMessages.some((m) => m.content.includes("<invoked_skills>"))
          ).toBe(true)
        }
      }
    )
  )

  it("routes cloud auxiliary calls strictly via OpenAgents API (/api/v1), enforces local loopback guard in --local mode, and wires /compact [shake|smolscan]", async () => {
    // 1. Slash command argument parser & registry
    expect(parseCompactCommandArgs("")).toEqual({ driver: "auto" })
    expect(parseCompactCommandArgs("shake")).toEqual({ driver: "shake" })
    expect(parseCompactCommandArgs("smolscan")).toEqual({ driver: "smolscan" })
    expect(parseCompactCommandArgs("smolscan focus on #14889")).toEqual({
      driver: "smolscan",
      focus: "focus on #14889"
    })
    expect(parseCompactCommandArgs("preserve auth")).toEqual({
      driver: "auto",
      focus: "preserve auth"
    })

    const compactDescriptor = BUILTIN_COMMANDS.find((c) => c.name === "compact")
    expect(compactDescriptor?.argumentHint).toBe("[shake|smolscan] [focus]")

    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-omp06-repo-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "oa-omp06-home-"))
    try {
      const session = new ChatSession(
        LOCAL_TEST_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        tmpRepo,
        undefined,
        {
          permissionMode: "bypassPermissions",
          bare: true,
          decisionSettings: { enabled: false }
        }
      )

      const cmdShake = BUILTIN_COMMAND_HANDLERS.compact!(
        "shake",
        "/compact shake",
        {} as never,
        {} as never
      )
      expect(cmdShake).toEqual({ kind: "compact", driver: "shake", focus: undefined })

      const cmdSmol = BUILTIN_COMMAND_HANDLERS.compact!(
        "smolscan retain ledger",
        "/compact smolscan retain ledger",
        {} as never,
        {} as never
      )
      expect(cmdSmol).toEqual({
        kind: "compact",
        driver: "smolscan",
        focus: "retain ledger"
      })

      // Seed session history and test explicit `driver: "shake"` vs `driver: "smolscan"` on `session.compactHistoryWithDecision`
      const seededHistory: Array<ChatMessage> = [
        { role: "user", content: "Turn 1: read a.ts for #14889" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "s1", name: "read", arguments: '{"file_path":"src/a.ts"}' }]
        },
        {
          role: "tool",
          toolCallId: "s1",
          toolName: "read",
          content: "export const a = 1\n" + "// line\n".repeat(500)
        },
        { role: "assistant", content: "Read src/a.ts." },
        { role: "user", content: "Turn 2: active follow-up" },
        { role: "assistant", content: "Working on Turn 2." }
      ]
      ;(session as unknown as { setHistory?: (h: Array<ChatMessage>) => void }).setHistory?.(
        seededHistory
      )
      // Directly populate session history via internal array reference
      const liveHistory = session.getHistory() as Array<ChatMessage>
      liveHistory.push(...seededHistory)

      const smolResult = await Effect.runPromise(
        session.compactHistoryWithDecision("retain ledger", {
          driver: "smolscan",
          smolscanCaller: ({ cells }) =>
            cells[0] ? `${cells[0].key}="Inspected src/a.ts in Turn 1."` : ""
        })
      )
      expect(smolResult.summary).toContain("Smolscan keep-mark compaction:")
      expect(
        session
          .getHistory()
          .map((m) => m.content)
          .join("\n")
      ).toContain(SMOLSCAN_LEDGER_OPEN_TAG)

      // 2. `--local` mode refuses non-loopback endpoint URLs and skips busy single-slot local servers cleanly
      await expect(
        requestSmolscanMarks({
          systemPrompt: "sys",
          userPrompt: "usr",
          cells: partitionHistoryIntoSmolscanCells(seededHistory, { seed: 1 }).cells,
          targetTokens: 4_000,
          mode: "local",
          forceLocalAuxiliaryCall: true,
          localEndpoint: {
            provider: "openai",
            model: "remote-model",
            baseUrl: "https://example.com/v1",
            protocol: "openai"
          }
        })
      ).rejects.toThrow(/Blocked non-loopback endpoint/i)

      const singleSlotSkip = await requestSmolscanMarks({
        systemPrompt: "sys",
        userPrompt: "usr",
        cells: partitionHistoryIntoSmolscanCells(seededHistory, { seed: 1 }).cells,
        targetTokens: 4_000,
        mode: "local",
        localEndpoint: LOCAL_TEST_ENDPOINT
      })
      expect(singleSlotSkip.ok).toBe(false)

      // 3. In cloud-capable profile, verify auxiliary HTTP call hits `${origin}/api/v1/chat/completions` exclusively
      if (cloudCapabilities.cloudEnabled) {
        const capturedUrls: Array<string> = []
        const capturedAuth: Array<string | null> = []
        const cells = partitionHistoryIntoSmolscanCells(seededHistory, { seed: 5 }).cells
        const cloudRes = await requestSmolscanMarks({
          systemPrompt: "sys",
          userPrompt: "usr",
          cells,
          targetTokens: 4_000,
          mode: "cloud",
          cloudAuth: {
            origin: "https://openagents.com",
            accountId: "acc_omp06",
            email: "dev@openagents.com",
            label: "OpenAgents Cloud",
            accessToken: "oa_test_token_omp06",
            authKind: "api-key"
          },
          fetchImpl: async (reqInput, reqInit) => {
            const url =
              typeof reqInput === "string"
                ? reqInput
                : reqInput instanceof URL
                  ? reqInput.href
                  : reqInput.url
            capturedUrls.push(url)
            const headers = new Headers(reqInit?.headers)
            capturedAuth.push(headers.get("authorization"))
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: `${cells[0]!.key}="Cloud note"` } }]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
        })
        expect(cloudRes.ok).toBe(true)
        expect(capturedUrls).toEqual(["https://openagents.com/api/v1/chat/completions"])
        expect(capturedAuth).toEqual(["Bearer oa_test_token_omp06"])
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
