import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  attemptPostEditAutoRepair,
  checkInMemorySyntax,
  localizeCulpritHunk
} from "../src/chat/editAutoRepair.ts"
import { type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  applyHashlineEdits,
  computeLineHash,
  createDefaultWorkspaceTools,
  type HashlineEditInput
} from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const localEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Post-Edit Parse-Failure Auto-Repair & Hashline PBT (#14886 / OMP-03)", () => {
  it("repairs localized TypeScript & JSON syntax breakages in ChatSession while keeping surrounding lines untouched", async () => {
    const ws = makeTempDir("psionic-autorepair-ts-")
    const initialTs = [
      "// header line 1",
      "export interface CalcInput {",
      "  readonly a: number",
      "  readonly b: number",
      "}",
      "",
      "export function computeTotal(input: CalcInput): number {",
      "  const base = input.a + input.b",
      "  return base",
      "}",
      "",
      "export const UNTOUCHED_FOOTER = 'keep-exact'",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(ws, "calc.ts"), initialTs, "utf8")
    fs.writeFileSync(path.join(ws, "config.json"), '{\n  "port": 8080,\n  "debug": false\n}\n', "utf8")

    const repairCalls: Array<{ readonly filePath: string; readonly attempt: number }> = []
    const session = new ChatSession(
      localEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      undefined,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        enableEditAutoRepair: true,
        editAutoRepairCaller: async (req) => {
          repairCalls.push({ filePath: req.filePath, attempt: req.attempt })
          if (req.filePath.endsWith("calc.ts")) {
            // Fix missing closing `)` on Math.max(0, base * 2
            return `<repaired_hunk>\n${req.brokenHunk.replace("Math.max(0, base * 2", "Math.max(0, base * 2)")}\n</repaired_hunk>`
          }
          if (req.filePath.endsWith("config.json")) {
            return `<repaired_hunk>\n{\n  "port": 9090,\n  "debug": true\n}\n</repaired_hunk>`
          }
          return undefined
        }
      }
    )

    let turnRound = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (!url.endsWith("/chat/completions")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      turnRound += 1
      if (turnRound === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_1",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "calc.ts" }) }
                    },
                    {
                      index: 1,
                      id: "call_read_2",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "config.json" }) }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      if (turnRound === 2) {
        // Introduce missing `)` in calc.ts and trailing comma in config.json
        const calcLines = initialTs.split("\n")
        const anchor9 = `9#${computeLineHash(calcLines[8]!)}`
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit_ts",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "calc.ts",
                          edits: [
                            {
                              startAnchor: anchor9,
                              op: "replace",
                              content: "  return Math.max(0, base * 2"
                            }
                          ]
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call_edit_json",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "config.json",
                          oldString: '  "port": 8080,\n  "debug": false',
                          newString: '  "port": 9090,\n  "debug": true,'
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({ choices: [{ delta: { content: "Completed edits cleanly." } }] })
      ])
    }

    await Effect.runPromise(Stream.runDrain(session.streamTurn("Update calc and config", { fetchImpl })))

    expect(repairCalls).toHaveLength(2)
    const repairedTs = fs.readFileSync(path.join(ws, "calc.ts"), "utf8")
    expect(checkInMemorySyntax("calc.ts", repairedTs, ws).ok).toBe(true)
    expect(repairedTs).toContain("  return Math.max(0, base * 2)")
    expect(repairedTs).toContain("export const UNTOUCHED_FOOTER = 'keep-exact'")

    const repairedJson = fs.readFileSync(path.join(ws, "config.json"), "utf8")
    expect(JSON.parse(repairedJson)).toEqual({ port: 9090, debug: true })

    const toolMessages = session.getHistory().filter((m) => m.role === "tool")
    const editToolOutputs = toolMessages.map((m) => m.content).join("\n")
    expect(editToolOutputs).toContain("[auto-repaired syntax error at lines")
    expect(editToolOutputs).not.toContain("[Edit Integrity WARNING:")
  })

  it("explicitly rejects plain reverts to pre-image and fails open if repair stays broken", async () => {
    const ws = makeTempDir("psionic-autorepair-revert-")
    const target = path.join(ws, "mod.ts")
    const preContent = "export function greet(): string {\n  return 'hello'\n}\n"
    const brokenPost = "export function greet(): string {\n  return 'world'(\n}\n"
    fs.writeFileSync(target, brokenPost, "utf8")

    const localized = localizeCulpritHunk(preContent, brokenPost, 2)
    expect(localized).toBeDefined()

    // Case 1: Attempt 1 tries to revert to pre-image -> rejected (`reverted_to_pre_image`), Attempt 2 supplies valid non-revert fix -> accepted!
    const attemptsSeen: Array<number> = []
    const recoveredAfterRevert = await attemptPostEditAutoRepair({
      cwd: ws,
      resolvedFilePath: target,
      displayPath: "mod.ts",
      preEditContent: preContent,
      toolOutputContent: "Edited mod.ts (1 replacement).\n[Edit Integrity WARNING: TypeScript syntax error]",
      mode: "local",
      activeEndpoint: localEndpoint,
      enableEditAutoRepair: true,
      caller: async (req) => {
        attemptsSeen.push(req.attempt)
        if (req.attempt === 1) {
          // Lazy revert back to original valid hunk -> MUST be rejected!
          return `<repaired_hunk>\n${req.preHunk}\n</repaired_hunk>`
        }
        return `<repaired_hunk>\nexport function greet(): string {\n  return 'world'\n}\n</repaired_hunk>`
      }
    })
    expect(attemptsSeen).toEqual([1, 2])
    expect(recoveredAfterRevert.repaired).toBe(true)
    expect(fs.readFileSync(target, "utf8")).toContain("return 'world'")

    // Case 2: Both attempts revert to pre-image -> rejected completely, leaving broken file + warning intact
    fs.writeFileSync(target, brokenPost, "utf8")
    const bothRevert = await attemptPostEditAutoRepair({
      cwd: ws,
      resolvedFilePath: target,
      displayPath: "mod.ts",
      preEditContent: preContent,
      toolOutputContent: "Edited mod.ts (1 replacement).\n[Edit Integrity WARNING: TypeScript syntax error]",
      mode: "local",
      activeEndpoint: localEndpoint,
      enableEditAutoRepair: true,
      caller: async (req) => `<repaired_hunk>\n${req.preHunk}\n</repaired_hunk>`
    })
    expect(bothRevert.repaired).toBe(false)
    expect(bothRevert.rejectedReason).toBe("reverted_to_pre_image")
    expect(bothRevert.content).toContain("[Edit Integrity WARNING:")
    expect(fs.readFileSync(target, "utf8")).toBe(brokenPost)
  })

  it("enforces --local loopback purity and routes cloud repairs strictly via OpenAgents API (/api/v1)", async () => {
    const ws = makeTempDir("psionic-autorepair-routing-")
    const target = path.join(ws, "route.ts")
    const preContent = "export const count = 1\n"
    const brokenPost = "export const count = (\n"
    fs.writeFileSync(target, brokenPost, "utf8")

    const observedRequests: Array<{ readonly url: string; readonly auth: string | null }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      observedRequests.push({ url, auth: headers.get("authorization") })
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "<repaired_hunk>\nexport const count = (2)\n</repaired_hunk>"
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const fakeCloudAuth = {
      origin: "https://custom-oa-gateway.example.test",
      accountId: "acc_test_1",
      email: "dev@example.test",
      label: "Test Account",
      accessToken: "oa_tok_test_123",
      authKind: "api-key" as const
    }

    // 1. In `--local` mode, even if `cloudAuth` is passed, ZERO cloud calls execute; hits local loopback only!
    const localOutcome = await attemptPostEditAutoRepair({
      cwd: ws,
      resolvedFilePath: target,
      displayPath: "route.ts",
      preEditContent: preContent,
      toolOutputContent: "Edited route.ts.\n[Edit Integrity WARNING: TS1005]",
      mode: "local",
      activeEndpoint: localEndpoint,
      cloudAuth: fakeCloudAuth,
      enableEditAutoRepair: true,
      fetchImpl: mockFetch
    })
    expect(localOutcome.repaired).toBe(true)
    expect(observedRequests).toHaveLength(1)
    expect(observedRequests[0]!.url).toBe("http://127.0.0.1:8093/v1/chat/completions")

    // 2. Non-loopback endpoint in `--local` mode throws/fails closed without firing fetch
    fs.writeFileSync(target, brokenPost, "utf8")
    observedRequests.length = 0
    await expect(
      attemptPostEditAutoRepair({
        cwd: ws,
        resolvedFilePath: target,
        displayPath: "route.ts",
        preEditContent: preContent,
        toolOutputContent: "Edited route.ts.\n[Edit Integrity WARNING: TS1005]",
        mode: "local",
        activeEndpoint: {
          provider: "openai",
          protocol: "openai",
          baseUrl: "https://example.invalid/v1",
          model: "remote"
        },
        enableEditAutoRepair: true,
        fetchImpl: mockFetch
      })
    ).rejects.toThrow(/Blocked non-loopback endpoint/)
    expect(observedRequests).toHaveLength(0)

    // 3. In cloud-enabled build (`mode: "auto"` + `cloudAuth`), routes strictly via `${cloudAuth.origin}/api/v1/chat/completions`
    if (cloudCapabilities.cloudEnabled) {
      fs.writeFileSync(target, brokenPost, "utf8")
      observedRequests.length = 0
      const cloudOutcome = await attemptPostEditAutoRepair({
        cwd: ws,
        resolvedFilePath: target,
        displayPath: "route.ts",
        preEditContent: preContent,
        toolOutputContent: "Edited route.ts.\n[Edit Integrity WARNING: TS1005]",
        mode: "auto",
        activeEndpoint: localEndpoint,
        cloudAuth: fakeCloudAuth,
        fetchImpl: mockFetch
      })
      expect(cloudOutcome.repaired).toBe(true)
      expect(observedRequests).toHaveLength(1)
      expect(observedRequests[0]!.url).toBe(
        "https://custom-oa-gateway.example.test/api/v1/chat/completions"
      )
      expect(observedRequests[0]!.auth).toBe("Bearer oa_tok_test_123")
      expect(observedRequests[0]!.url).not.toContain("googleapis.com")
    }
  })

  propTest(
    "multi-hunk non-overlapping Hashline edits match exact line-indexed reference model across random combinations",
    property(
      gen.tuple(
        gen.array(gen.int({ min: 100, max: 999 }), { minLength: 8, maxLength: 20 }),
        gen.int({ min: 1, max: 3 }),
        gen.int({ min: 5, max: 7 })
      ),
      ([values, idxA, idxB]) => {
        const lines = values.map((v, i) => `const slot_${i + 1} = ${v}`)
        const source = lines.join("\n")
        const safeB = Math.min(lines.length, Math.max(idxA + 2, idxB))
        const edits: ReadonlyArray<HashlineEditInput> = [
          {
            startAnchor: `${idxA}#${computeLineHash(lines[idxA - 1]!)}`,
            op: "replace",
            content: `const slot_${idxA}_updated = true`
          },
          {
            startAnchor: `${safeB}#${computeLineHash(lines[safeB - 1]!)}`,
            op: "insert_after",
            content: `const inserted_after_${safeB} = 0`
          }
        ]
        const res = applyHashlineEdits(source, edits)
        expect(res.ok).toBe(true)
        if (!res.ok) return

        // Reference top-down calculation adjusting for indices:
        const expected = [...lines]
        expected.splice(safeB, 0, `const inserted_after_${safeB} = 0`)
        expected[idxA - 1] = `const slot_${idxA}_updated = true`
        expect(res.content).toBe(expected.join("\n"))
      }
    )
  )
})
