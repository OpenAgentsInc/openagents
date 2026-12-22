import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ATIF_EXT_OPENAGENTS_TRACE,
  buildConsolidatedTrajectoriesDocument,
  serializeAtifRecordsToJsonl
} from "@openagentsinc/shared/atif-v2.ts"
import { invalidateEarnUnsoldScanCache } from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function writeEligibleNativeSession(sessionsDir: string, sessionId: string, mtimeMs: number): string {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const ts = new Date(mtimeMs).toISOString()
  const filePath = path.join(sessionsDir, `${sessionId}.jsonl`)
  const lines = [
    JSON.stringify({
      type: "session_start",
      uuid: "u1",
      parentUuid: null,
      ts,
      sessionId,
      cwd: "/tmp/work",
      provider: "openagents",
      model: "openagents/pq4a",
      baseUrl: "https://openagents.com/api/v1"
    }),
    JSON.stringify({
      type: "user_prompt",
      uuid: "u2",
      parentUuid: "u1",
      ts,
      turn: 1,
      turnId: `${sessionId}:turn_1`,
      prompt: `Implement feature for ${sessionId} and run tests.`
    }),
    JSON.stringify({
      type: "tool_call",
      uuid: "u3",
      parentUuid: "u2",
      ts,
      turn: 1,
      round: 1,
      id: "call_1",
      name: "read",
      arguments: JSON.stringify({ filePath: "src/index.ts" }),
      summary: "read src/index.ts",
      ok: true,
      content: "export const x = 1"
    }),
    JSON.stringify({
      type: "tool_call",
      uuid: "u4",
      parentUuid: "u3",
      ts,
      turn: 1,
      round: 2,
      id: "call_2",
      name: "edit",
      arguments: JSON.stringify({ filePath: "src/index.ts", oldString: "1", newString: "2" }),
      summary: "edit src/index.ts",
      ok: true,
      content: "Applied 1 edit"
    }),
    JSON.stringify({
      type: "tool_call",
      uuid: "u5",
      parentUuid: "u4",
      ts,
      turn: 1,
      round: 3,
      id: "call_3",
      name: "bash",
      arguments: JSON.stringify({ command: "node --test" }),
      summary: "node --test",
      ok: true,
      content: "exit 0\nPASS"
    }),
    JSON.stringify({
      type: "assistant_turn",
      uuid: "u6",
      parentUuid: "u5",
      ts,
      turn: 1,
      turnId: `${sessionId}:turn_1`,
      text: `Completed ${sessionId}.`,
      reasoning: "Verified tests."
    })
  ]
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8")
  const sec = mtimeMs / 1000
  fs.utimesSync(filePath, sec, sec)
  return filePath
}

function writeIneligibleShortSession(sessionsDir: string, sessionId: string, mtimeMs: number): void {
  fs.mkdirSync(sessionsDir, { recursive: true })
  const ts = new Date(mtimeMs).toISOString()
  const filePath = path.join(sessionsDir, `${sessionId}.jsonl`)
  const lines = [
    JSON.stringify({ type: "session_start", sessionId, ts, model: "openagents/pq4a" }),
    JSON.stringify({ type: "user_prompt", ts, turn: 1, prompt: "hi" }),
    JSON.stringify({ type: "assistant_turn", ts, turn: 1, text: "hello!" })
  ]
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8")
  const sec = mtimeMs / 1000
  fs.utimesSync(filePath, sec, sec)
}

afterEach(() => {
  invalidateEarnUnsoldScanCache()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15026 — earn status vs earn scan parity and native+imported session deduplication", () => {
  it("deduplicates both direct earn import and exported trajectoryId copies against the native session", async () => {
    const homeDir = makeTmpDir("oa-15026-home-")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    const exportTmpDir = makeTmpDir("oa-15026-export-")
    const baseTime = Date.UTC(2026, 11, 22, 9, 5, 14)

    const dupSessionId = "2026-12-22_09-05-14-d5915ea0"
    const nativePath = writeEligibleNativeSession(sessionsDir, dupSessionId, baseTime)
    for (let i = 1; i <= 3; i += 1) {
      writeEligibleNativeSession(sessionsDir, `2026-12-22_09-0${i}-00-native0${i}`, baseTime - i * 60_000)
    }

    // 1. Direct `earn import` of the native JSONL session into default exports/imported dir
    const importOut1: Array<string> = []
    const impCode1 = await runEarnCli(["import", nativePath, "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => importOut1.push(c),
      stderr: () => {}
    })
    expect(impCode1).toBe(0)

    // 2. Also write an exported ATIF-v2.0 file named `earn-trace.atif.jsonl` whose `trajectoryId`
    // equals the native `sessionId` (`2026-12-22_09-05-14-d5915ea0`) with slightly altered step
    // text (so `stepsDigest` differs, reproducing the exact #15026 double-count shape) and import it
    // into a custom `--out` directory.
    const customImportDir = path.join(exportTmpDir, "custom-imported")
    const exportedFile = path.join(exportTmpDir, "earn-trace.atif.jsonl")
    const exportedRecords = buildConsolidatedTrajectoriesDocument({
      createTime: new Date(baseTime).toISOString(),
      sessions: [{ sessionId: dupSessionId, session: {} }],
      trajectories: [
        {
          sessionId: dupSessionId,
          trajectoryId: dupSessionId,
          trajectory: {
            status: "completed",
            agent: { name: "psionic-code", version: "0.6.0", model: { name: "openagents/pq4a" } },
            extensions: { [ATIF_EXT_OPENAGENTS_TRACE]: { source_harness: "psionic-code" } }
          },
          steps: [
            {
              step_id: 1,
              source: "user",
              start_time: "2026-12-22T09:05:14Z",
              end_time: "2026-12-22T09:05:14Z",
              content: [{ type: "text", text: "Exported variant prompt text for d5915ea0" }]
            },
            {
              step_id: 2,
              source: "agent",
              start_time: "2026-12-22T09:05:15Z",
              end_time: "2026-12-22T09:05:15Z",
              model: { name: "openagents/pq4a" },
              content: [
                { type: "action", action_id: "c1" },
                { type: "action", action_id: "c2" }
              ],
              actions: [
                {
                  action_id: "c1",
                  type: "tool",
                  name: "read",
                  arguments: { filePath: "a.ts" },
                  output: [{ type: "text", text: "ok" }]
                },
                {
                  action_id: "c2",
                  type: "tool",
                  name: "edit",
                  arguments: { filePath: "a.ts" },
                  output: [{ type: "text", text: "edited" }]
                }
              ]
            },
            {
              step_id: 3,
              source: "agent",
              start_time: "2026-12-22T09:05:16Z",
              end_time: "2026-12-22T09:05:16Z",
              model: { name: "openagents/pq4a" },
              content: [{ type: "action", action_id: "c3" }],
              actions: [
                {
                  action_id: "c3",
                  type: "tool",
                  name: "bash",
                  arguments: { command: "vitest run" },
                  output: [{ type: "text", text: "PASS" }]
                }
              ]
            },
            {
              step_id: 4,
              source: "agent",
              start_time: "2026-12-22T09:05:17Z",
              end_time: "2026-12-22T09:05:17Z",
              model: { name: "openagents/pq4a" },
              content: [{ type: "text", text: "All tests green." }]
            }
          ]
        }
      ]
    })
    fs.writeFileSync(exportedFile, `${serializeAtifRecordsToJsonl(exportedRecords)}\n`, "utf8")

    const impCode2 = await runEarnCli(
      ["import", exportedFile, "--out", customImportDir, "--json"],
      {
        homeDir,
        traceSellerDir,
        stdout: () => {},
        stderr: () => {}
      }
    )
    expect(impCode2).toBe(0)

    // Interleave 45 newer 1-turn ineligible `-p` sessions so `earn status` and `earn scan --limit 20`
    // must traverse past >40 short files and still agree on all 4 unique eligible sessions.
    for (let i = 0; i < 45; i += 1) {
      writeIneligibleShortSession(sessionsDir, `short-prompt-${i}`, baseTime + (i + 1) * 1000)
    }

    const statusOut: Array<string> = []
    const statusExit = await runEarnCli(["status", "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => statusOut.push(c),
      stderr: () => {}
    })
    expect(statusExit).toBe(0)
    const statusJson = JSON.parse(statusOut.join("")) as {
      readonly unsoldEligibleCount: number
      readonly estimatedPrivateTotalSats: number
      readonly estimatedPublicTotalSats: number
    }

    const scanDefaultOut: Array<string> = []
    const scanDefaultExit = await runEarnCli(["scan", "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => scanDefaultOut.push(c),
      stderr: () => {}
    })
    expect(scanDefaultExit).toBe(0)
    const scanDefaultJson = JSON.parse(scanDefaultOut.join("")) as {
      readonly count: number
      readonly traces: ReadonlyArray<{
        readonly sessionId: string
        readonly filePath: string
        readonly estimatedPrivateSats: number
        readonly estimatedPublicSats: number
      }>
    }

    const scanLimit20Out: Array<string> = []
    const scanLimit20Exit = await runEarnCli(["scan", "--limit", "20", "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => scanLimit20Out.push(c),
      stderr: () => {}
    })
    expect(scanLimit20Exit).toBe(0)
    const scanLimit20Json = JSON.parse(scanLimit20Out.join("")) as typeof scanDefaultJson

    // Exact unique count is 4 (never 5, 6, or 7) and native file wins over imported duplicates
    expect(statusJson.unsoldEligibleCount).toBe(4)
    expect(scanDefaultJson.count).toBe(4)
    expect(scanLimit20Json.count).toBe(4)

    const scanPrivSum = scanDefaultJson.traces.reduce((s, t) => s + t.estimatedPrivateSats, 0)
    const scanPubSum = scanDefaultJson.traces.reduce((s, t) => s + t.estimatedPublicSats, 0)
    expect(statusJson.estimatedPrivateTotalSats).toBe(scanPrivSum)
    expect(statusJson.estimatedPublicTotalSats).toBe(scanPubSum)

    const sessionIds = scanDefaultJson.traces.map((t) => t.sessionId)
    expect(sessionIds).toContain(dupSessionId)
    expect(sessionIds.some((id) => id.includes("earn-trace"))).toBe(false)
    const winner = scanDefaultJson.traces.find((t) => t.sessionId === dupSessionId)
    expect(winner?.filePath).toBe(nativePath)
  })
})
