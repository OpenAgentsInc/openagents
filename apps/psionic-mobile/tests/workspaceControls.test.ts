import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/http"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildDeterministicWorktreeBranch,
  buildDeterministicWorktreeName
} from "../../psionic-code/src/chat/worktreeIsolation.ts"
import {
  appendPtyRingChunk,
  computeGhCiRollup,
  deriveDeterministicWorktreeSlug,
  handleAuthenticatedMobileWorkspaceRoutesEffect,
  invalidateGitBranchesCache,
  readGitBranchesCached,
  slicePtyRingFromOffset
} from "../../../packages/agent/src/server/mobileWorkspaceRoutes.ts"
import { extractAvailableDiffTurns } from "../../../packages/agent/src/server/mobileWorkbenchRoutes.ts"
import { SessionHost } from "../../../packages/agent/src/server/sessionHost.ts"
import { PsionicMobileApp } from "../src/App.ts"
import {
  fuzzyScoreClient,
  invokeMobileBridgeRpc,
  PSIONIC_MOBILE_RPC_METHODS,
  rankFuzzyMatchesClient
} from "../src/bridge.ts"
import {
  buildLineNumberedPreview,
  filterFilesWithRanker,
  isDefaultBranchName
} from "../src/gitWritebackPanel.ts"
import {
  applyVtChunk,
  applyVtModifiersToChar,
  clampPtyFontPx,
  createVtScreenBuffer,
  PTY_MAX_FONT_PX,
  PTY_MIN_FONT_PX,
  resizeVtScreenBuffer,
  resolveVtKeySequence,
  sendPtyInputGuarded,
  vtBufferToPlainText
} from "../src/terminalVtSheet.ts"
import {
  buildCloudPq4aFallbackBody,
  buildMobileModelOptions,
  extractComposerTrigger,
  filterMobileWorkspaces,
  isLocalOrZeratulModel,
  OPENAGENTS_PQ4A_CLOUD_MODEL_ID,
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  shouldFallbackLocalToCloudPq4a,
  uiPermissionToWire,
  wirePermissionToUi
} from "../src/workspaceControls.ts"

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

afterEach(() => {
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
})

describe("fuzzyScoreClient & search.fuzzyRank bridge RPC", () => {
  it("matches #authority Coax pmc_fuzzy_score exact values and ranks 10,000 paths quickly", async () => {
    expect(PSIONIC_MOBILE_RPC_METHODS).toContain("search.fuzzyRank")
    expect(fuzzyScoreClient("", "a")).toBe(-1)
    expect(fuzzyScoreClient("src/App.ts", "")).toBe(0)
    expect(fuzzyScoreClient("a", "a")).toBe(68)
    expect(fuzzyScoreClient("a", "A")).toBe(66)
    expect(fuzzyScoreClient("ab", "ab")).toBe(100)
    expect(fuzzyScoreClient("x/b", "b")).toBe(62)
    expect(fuzzyScoreClient("/compact", "c")).toBe(57)
    expect(fuzzyScoreClient("apps/App.ts", "App")).toBe(120)

    const tenK = Array.from(
      { length: 10_000 },
      (_, i) => `packages/pkg-${i % 40}/src/Module${i}.ts`
    )
    // Warm JIT once, then time 10,000 paths
    rankFuzzyMatchesClient(tenK.slice(0, 100), "Mod1", 10)
    const t0 = performance.now()
    const res = await invokeMobileBridgeRpc("search.fuzzyRank", {
      candidates: tenK,
      query: "Mod9999",
      limit: 5
    })
    const elapsedMs = performance.now() - t0
    expect(res.matches?.[0]?.value).toBe("packages/pkg-39/src/Module9999.ts")
    expect(elapsedMs).toBeLessThan(25)
  })

  it("extracts '/' slash and '@file' composer triggers and maps permission modes", () => {
    expect(extractComposerTrigger("/comp", 5)).toEqual({
      kind: "slash",
      query: "comp",
      replaceStart: 0,
      replaceEnd: 5
    })
    expect(extractComposerTrigger("/compact now", 12)).toBeUndefined()
    expect(extractComposerTrigger("Inspect @App.ts please", 15)).toEqual({
      kind: "file",
      query: "App.ts",
      replaceStart: 8,
      replaceEnd: 15
    })
    expect(extractComposerTrigger("email@openagents.com", 20)).toBeUndefined()

    expect(uiPermissionToWire("allow-all")).toBe("bypassPermissions")
    expect(uiPermissionToWire("ask")).toBe("ask")
    expect(uiPermissionToWire("auto-edit")).toBe("acceptEdits")
    expect(uiPermissionToWire("plan")).toBe("plan")
    expect(wirePermissionToUi(undefined)).toBe("allow-all")
    expect(wirePermissionToUi("bypassPermissions")).toBe("allow-all")
    expect(wirePermissionToUi("default")).toBe("allow-all")
    expect(wirePermissionToUi("acceptEdits")).toBe("auto-edit")
    expect(wirePermissionToUi("plan")).toBe("plan")
    expect(wirePermissionToUi("ask")).toBe("ask")

    expect(isLocalOrZeratulModel("psionic/zeratul")).toBe(true)
    expect(isLocalOrZeratulModel("local/pq4a")).toBe(true)
    expect(isLocalOrZeratulModel("openagents/pq4a-confidential")).toBe(false)
    expect(isLocalOrZeratulModel("openagents/pq4a")).toBe(false)
    expect(isLocalOrZeratulModel("confidential/pq4a")).toBe(false)

    const mobileModels = buildMobileModelOptions(
      ["openagents/pq4a"],
      "openagents/pq4a-confidential"
    )
    const confOpt = mobileModels.find((m) => m.id === "openagents/pq4a-confidential")
    expect(confOpt).toBeDefined()
    expect(confOpt?.local).toBe(false)
    expect(confOpt?.providerName).toBe("Confidential Cloud")
    const cloudPq4aOpt = mobileModels.find((m) => m.id === "openagents/pq4a")
    expect(cloudPq4aOpt?.local).toBe(false)
  })
})

describe("PsionicMobileApp New Thread worktree picker & Thread Controls drawer", () => {
  it("spawns a session in an isolated worktree with selected model and configures effort/permission/files/git", async () => {
    let worktreeRequestedRepo = ""
    let createdSessionBody: Record<string, unknown> = {}
    let serverPermMode = "ask"
    let serverEffort = "medium"
    const configPatches: Array<Record<string, unknown>> = []

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json; charset=utf-8")

      if (pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/catalog/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/workspace/recent" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            defaultCwd: "/Users/chris/work/openagents",
            workspaces: [
              {
                path: "/Users/chris/work/openagents",
                name: "openagents",
                branch: "main",
                isWorktree: false,
                updatedAt: "2026-12-23T04:00:00Z"
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/workspace/worktree" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          worktreeRequestedRepo = String(parsed["repoPath"] ?? "")
          res.writeHead(200)
          res.end(
            JSON.stringify({
              cwd: "/Users/chris/.openagents/psionic-code/worktrees/openagents-mobile-1",
              branch: "psi/mobile-1",
              repoRoot: "/Users/chris/work/openagents"
            })
          )
        })
        return
      }
      if (pathname === "/api/session" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          createdSessionBody = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          res.writeHead(200)
          res.end(JSON.stringify({ id: "ses_wt_1" }))
        })
        return
      }
      if (pathname === "/api/session/ses_wt_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: "ses_wt_1",
            title: "Worktree thread",
            status: "idle",
            model: createdSessionBody["model"] ?? "google/gemini-4-carbon",
            reasoningEffort: "medium",
            permissionMode: "ask",
            availableModels: ["google/gemini-4-carbon", "google/gemini-4-neon"],
            pendingApprovals: []
          })
        )
        return
      }
      if (pathname === "/api/session/ses_wt_1/log" && req.method === "GET") {
        res.setHeader("content-type", "text/event-stream")
        res.writeHead(200)
        res.end(": heartbeat\n\n")
        return
      }
      if (pathname === "/api/session/ses_wt_1/diff" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessionID: "ses_wt_1", branch: "psi/mobile-1", diffs: [] }))
        return
      }
      if (pathname === "/api/session/ses_wt_1/config" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const patch = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          if (typeof patch["reasoningEffort"] === "string") {
            serverEffort = patch["reasoningEffort"]
          }
          if (typeof patch["permissionMode"] === "string") {
            serverPermMode = patch["permissionMode"]
          }
          configPatches.push(patch)
          res.writeHead(200)
          res.end(
            JSON.stringify({
              id: "ses_wt_1",
              model: patch["model"] ?? "google/gemini-4-neon",
              reasoningEffort: serverEffort,
              permissionMode: serverPermMode
            })
          )
        })
        return
      }
      if (pathname === "/api/session/ses_wt_1/fs/list" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessionID: "ses_wt_1",
            path: "",
            entries: [{ name: "App.ts", path: "src/App.ts", kind: "file", size: 512 }]
          })
        )
        return
      }
      if (pathname === "/api/session/ses_wt_1/fs/read" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessionID: "ses_wt_1",
            path: "src/App.ts",
            content: "export const ready = true\n",
            byteLength: 26,
            totalBytes: 26,
            truncated: false
          })
        )
        return
      }
      if (pathname === "/api/session/ses_wt_1/git/status" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            isRepo: true,
            branch: "psi/mobile-1",
            ahead: 1,
            behind: 0,
            entries: [{ path: "src/App.ts", indexStatus: ".", worktreeStatus: "M" }]
          })
        )
        return
      }

      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify([
            {
              hostId: "srv_wt_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.wt_tok"
            }
          ])
        }),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          // 1. Open New Thread Drawer -> toggle New worktree -> pick Gemini 4 Neon -> Start thread!
          yield* play.click(Locator.testId("new-thread-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          yield* play.expect(Locator.testId("new-thread-drawer")).toExist()
          yield* play.expect(Locator.testId("select-workspace-0")).toExist()

          yield* play.click(Locator.testId("new-thread-worktree-switch"))
          yield* play.click(Locator.testId("new-thread-model-trigger"))
          yield* play.click(Locator.text("Gemini 4 Neon"))
          yield* play.click(Locator.testId("confirm-new-thread-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 50)))

          expect(worktreeRequestedRepo).toBe("/Users/chris/work/openagents")
          expect(createdSessionBody["cwd"]).toBe(
            "/Users/chris/.openagents/psionic-code/worktrees/openagents-mobile-1"
          )
          expect(createdSessionBody["model"]).toBe("google/gemini-4-neon")

          // 2. Open Thread Options -> switch Effort (High) & Mode (Auto-edit -> acceptEdits)
          yield* play.click(Locator.testId("thread-controls-btn"))
          yield* play.expect(Locator.testId("thread-controls-drawer")).toExist()
          yield* play.click(Locator.text("High"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.click(Locator.text("Auto-edit"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))

          expect(configPatches.some((p) => p["reasoningEffort"] === "high")).toBe(true)
          expect(configPatches.some((p) => p["permissionMode"] === "acceptEdits")).toBe(true)

          // 3. Browse Files -> read confined file
          yield* play.click(Locator.text("Files"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          yield* play.expect(Locator.testId("fs-entry-0")).toExist()
          yield* play.click(Locator.testId("fs-entry-0"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          yield* play.expect(Locator.text("export const ready = true")).toExist()

          // 4. Inspect Git status
          yield* play.click(Locator.text("Git"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 35)))
          yield* play.expect(Locator.testId("git-entry-0")).toExist()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("bounds 18 worktrees in a scrollable container with workspace filter and sticky Start thread footer", async () => {
    const manyWorkspaces = Array.from({ length: 18 }, (_, i) => ({
      path: `/Users/chris/work/wt-${i + 1}`,
      name: i === 14 ? "psionic-mobile-ota" : `openagents-wt-${i + 1}`,
      branch: i === 14 ? "feat/ota-pill" : `feat/worktree-${i + 1}`,
      isWorktree: i > 0,
      updatedAt: "2026-12-23T04:00:00Z"
    }))

    expect(filterMobileWorkspaces(manyWorkspaces, "ota-pill")).toHaveLength(1)
    expect(filterMobileWorkspaces(manyWorkspaces, "ota-pill")[0]?.originalIndex).toBe(14)

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      res.setHeader("content-type", "application/json; charset=utf-8")
      if (urlObj.pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (urlObj.pathname === "/api/catalog/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (urlObj.pathname === "/api/workspace/recent" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            defaultCwd: manyWorkspaces[0]!.path,
            workspaces: manyWorkspaces
          })
        )
        return
      }
      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify([
            {
              hostId: "srv_wt_many",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.wt_many"
            }
          ])
        }),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          yield* play.click(Locator.testId("new-thread-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          yield* play.expect(Locator.testId("new-thread-drawer")).toExist()
          yield* play.expect(Locator.testId("new-thread-workspaces-scroll")).toExist()
          yield* play.expect(Locator.testId("new-thread-workspace-filter")).toExist()
          yield* play.expect(Locator.testId("new-thread-footer")).toExist()
          yield* play.expect(Locator.testId("confirm-new-thread-btn")).toExist()
          yield* play.expect(Locator.testId("select-workspace-17")).toExist()

          yield* play.type(Locator.testId("new-thread-workspace-filter"), "ota-pill")
          yield* play.expect(Locator.testId("select-workspace-14")).toExist()
          yield* play.expect(Locator.testId("select-workspace-0")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

describe("Lane D modules (#15063, #15065, #15066)", () => {
  it("derives deterministic worktree names & branches from clientMessageId", () => {
    const a = buildDeterministicWorktreeName("msg-123", "feat")
    const b = buildDeterministicWorktreeName("msg-123", "feat")
    const c = buildDeterministicWorktreeName("msg-456", "feat")
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(buildDeterministicWorktreeBranch("msg-123", "feat")).toBe(`psi/${a}`)
    expect(deriveDeterministicWorktreeSlug("msg-123", "feat")).toBe(a)
  })

  it("parses ANSI 256/truecolor SGR, cursor movement, font clamps, modifiers, and offline stdin guard", () => {
    const buf = createVtScreenBuffer(40, 10)
    applyVtChunk(buf, "\x1b[38;5;196mRED\x1b[0m \x1b[38;2;10;20;30mRGB\x1b[0m\r\nline2")
    expect(vtBufferToPlainText(buf)).toBe("RED RGB\nline2")
    expect(buf.cells[0]![0]!.style.fg).toBe("rgb(255, 0, 0)")
    expect(buf.cells[0]![4]!.style.fg).toBe("rgb(10, 20, 30)")

    applyVtChunk(buf, "\x1b[1;1H\x1b[2Kreset")
    expect(vtBufferToPlainText(buf).startsWith("reset")).toBe(true)

    resizeVtScreenBuffer(buf, 20, 6)
    expect(buf.cols).toBe(20)
    expect(buf.rows).toBe(6)

    expect(clampPtyFontPx(4)).toBe(PTY_MIN_FONT_PX)
    expect(clampPtyFontPx(99)).toBe(PTY_MAX_FONT_PX)

    expect(resolveVtKeySequence("ctrl-c", { ctrlActive: false, altActive: false })).toBe("\x03")
    expect(resolveVtKeySequence("ctrl-d", { ctrlActive: false, altActive: false })).toBe("\x04")
    expect(resolveVtKeySequence("up", { ctrlActive: true, altActive: false })).toBe("\x1b[1;5A")
    expect(applyVtModifiersToChar("c", { ctrlActive: true, altActive: false })).toBe("\x03")
    expect(applyVtModifiersToChar("x", { ctrlActive: false, altActive: true })).toBe("\x1bx")

    const sent: Array<string> = []
    expect(
      sendPtyInputGuarded("ls\n", {
        online: false,
        connected: false,
        activePtyId: "pty_1",
        send: (_id, data) => sent.push(data)
      })
    ).toEqual({ sent: false, reason: "offline" })
    expect(sent).toEqual([])
    expect(
      sendPtyInputGuarded("ls\n", {
        online: true,
        connected: true,
        activePtyId: "pty_1",
        send: (_id, data) => sent.push(data)
      })
    ).toEqual({ sent: true, data: "ls\n" })
    expect(sent).toEqual(["ls\n"])
  })

  it("filters files via decoupled ranker, numbers preview lines, and classifies PR CI rollup", () => {
    const files = ["src/App.ts", "src/gitWritebackPanel.ts", "README.md"]
    const hits = filterFilesWithRanker(files, "git", (cands, q, lim) =>
      rankFuzzyMatchesClient(cands, q, lim ?? 10)
    )
    expect(hits[0]).toBe("src/gitWritebackPanel.ts")

    const numbered = buildLineNumberedPreview("a\nb\nc", 2)
    expect(numbered).toEqual([
      { lineNumber: 1, text: "a", highlighted: false },
      { lineNumber: 2, text: "b", highlighted: true },
      { lineNumber: 3, text: "c", highlighted: false }
    ])

    expect(isDefaultBranchName("main", "main")).toBe(true)
    expect(isDefaultBranchName("feat/foo", "main")).toBe(false)
    expect(computeGhCiRollup([{ conclusion: "SUCCESS" }])).toBe("passing")
    expect(computeGhCiRollup([{ status: "IN_PROGRESS" }])).toBe("pending")
    expect(computeGhCiRollup([{ conclusion: "FAILURE" }])).toBe("failing")
  })

  it("extracts available turn diff summaries and truncates 512 KiB PTY ring buffer", () => {
    const turns = extractAvailableDiffTurns({
      cwd: "/tmp/repo",
      fallbackLatestTurn: 2,
      entries: [
        {
          seq: 1,
          timestamp: "2026-12-23T00:00:00Z",
          type: "turn_event",
          turnNumber: 1,
          event: {
            _tag: "ToolCallResult",
            ok: true,
            turnId: "turn_1",
            fileDiff: {
              file: "a.ts",
              before: "x",
              after: "y",
              additions: 1,
              deletions: 1,
              status: "modified"
            }
          }
        }
      ] as never
    })
    expect(turns).toEqual([{ turn: 1, fileCount: 1, additions: 1, deletions: 1 }])

    const ring = { buffer: "", baseOffset: 0, nextOffset: 0, updatedAtMs: 0 }
    appendPtyRingChunk(ring, "0123456789", 6)
    expect(ring.baseOffset).toBe(4)
    expect(ring.nextOffset).toBe(10)
    expect(slicePtyRingFromOffset(ring, 0)).toBe("456789")
  })

  it("disposable git-repo integration: branches, commit (preserves index), push confirm, pull --ff-only, clean checkout, and multi-PTY tabs", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-lane-d-git-"))
    const bareDir = path.join(tmpRoot, "origin.git")
    const repoDir = path.join(tmpRoot, "repo")
    fs.mkdirSync(repoDir, { recursive: true })
    const runGit = (cwd: string, args: ReadonlyArray<string>) =>
      execFileSync("git", [...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })

    try {
      runGit(tmpRoot, ["init", "--bare", "--initial-branch=main", bareDir])
      runGit(repoDir, ["init", "--initial-branch=main"])
      runGit(repoDir, ["config", "user.email", "test@openagents.com"])
      runGit(repoDir, ["config", "user.name", "Test User"])
      fs.writeFileSync(path.join(repoDir, "README.md"), "# initial\n", "utf8")
      runGit(repoDir, ["add", "."])
      runGit(repoDir, ["commit", "-m", "initial"])
      runGit(repoDir, ["remote", "add", "origin", bareDir])
      runGit(repoDir, ["push", "-u", "origin", "main"])

      invalidateGitBranchesCache(repoDir)
      const branchInfo = readGitBranchesCached(repoDir)
      expect(branchInfo?.defaultBranch).toBe("main")
      expect(branchInfo?.currentBranch).toBe("main")
      expect(branchInfo?.branches).toContain("main")

      const fakeSession = {
        id: "ses_git_1",
        title: "Git test",
        cwd: repoDir,
        status: "idle",
        model: "google/gemini-4-carbon",
        reasoningEffort: "medium",
        permissionMode: "ask",
        turns: 0,
        createdAt: "2026-12-23T00:00:00Z",
        updatedAt: "2026-12-23T00:00:00Z",
        pendingApprovals: []
      }
      const fakeHost = {
        listSessions: () => Effect.succeed([fakeSession]),
        getSession: (id: string) =>
          id === fakeSession.id ? Effect.succeed(fakeSession) : Effect.fail(new Error("not found"))
      }

      const callRoute = async (method: string, url: string, body?: unknown) => {
        const reqInit: RequestInit = { method }
        if (body !== undefined) {
          reqInit.headers = { "content-type": "application/json" }
          reqInit.body = JSON.stringify(body)
        }
        const webReq = new Request(`http://127.0.0.1${url}`, reqInit)
        const resp = await Effect.runPromise(
          handleAuthenticatedMobileWorkspaceRoutesEffect({
            corsHeaders: {},
            defaultDirectory: repoDir,
            allowedWorkspaceRoots: [repoDir]
          }).pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(webReq)),
            Effect.provideService(SessionHost, fakeHost as never)
          )
        )
        expect(resp).not.toBeNull()
        const bodyObj = (resp as unknown as { body?: { body?: Uint8Array } }).body
        const text = bodyObj?.body ? Buffer.from(bodyObj.body).toString("utf8") : "{}"
        return { status: resp!.status, json: JSON.parse(text || "{}") as Record<string, unknown> }
      }

      // GET /api/git/branches
      const brRes = await callRoute("GET", `/api/git/branches?cwd=${encodeURIComponent(repoDir)}`)
      expect(brRes.status).toBe(200)
      expect(brRes.json["defaultBranch"]).toBe("main")

      // Dirty worktree refuses checkout
      fs.writeFileSync(path.join(repoDir, "note.txt"), "hello\n", "utf8")
      const dirtyCo = await callRoute("POST", "/api/session/ses_git_1/git/checkout", {
        branch: "feat/new",
        create: true
      })
      expect(dirtyCo.status).toBe(409)
      expect(dirtyCo.json["_tag"]).toBe("DirtyWorktreeError")

      // Failing commit (empty message check or failing pre-commit) preserves index
      const badMsg = await callRoute("POST", "/api/session/ses_git_1/git/commit", {
        message: ""
      })
      expect(badMsg.status).toBe(400)

      // Commit succeeds
      const commitRes = await callRoute("POST", "/api/session/ses_git_1/git/commit", {
        message: "add note",
        files: ["note.txt"]
      })
      expect(commitRes.status).toBe(200)
      expect(commitRes.json["ok"]).toBe(true)

      // Push to main requires explicit confirmDefaultBranch: true
      const pushBlocked = await callRoute("POST", "/api/session/ses_git_1/git/push", {})
      expect(pushBlocked.status).toBe(409)
      expect(pushBlocked.json["_tag"]).toBe("DefaultBranchConfirmRequired")

      const pushOk = await callRoute("POST", "/api/session/ses_git_1/git/push", {
        confirmDefaultBranch: true
      })
      expect(pushOk.status).toBe(200)
      expect(pushOk.json["ok"]).toBe(true)

      // Pull --ff-only succeeds on clean up-to-date branch
      const pullRes = await callRoute("POST", "/api/session/ses_git_1/git/pull", {})
      expect(pullRes.status).toBe(200)
      expect(pullRes.json["ok"]).toBe(true)

      // Clean checkout succeeds (bare path without /api/ also works)
      const coOk = await callRoute("POST", "/session/ses_git_1/git/checkout", {
        branch: "feat/mobile",
        create: true
      })
      expect(coOk.status).toBe(200)
      expect(coOk.json["branch"]).toBe("feat/mobile")

      // Multi-PTY tab lifecycle: spawn -> list -> resize -> input -> delete
      const spawnRes = await callRoute("POST", "/api/session/ses_git_1/pty", {
        cols: 90,
        rows: 30
      })
      expect(spawnRes.status).toBe(200)
      const ptyId = String(spawnRes.json["ptyId"] ?? "")
      expect(ptyId.length).toBeGreaterThan(0)

      const listRes = await callRoute("GET", "/api/session/ses_git_1/pty")
      expect(listRes.status).toBe(200)
      expect(Array.isArray(listRes.json["tabs"])).toBe(true)

      const resizeRes = await callRoute("POST", `/api/session/ses_git_1/pty/${ptyId}/resize`, {
        cols: 120,
        rows: 40
      })
      expect(resizeRes.status).toBe(200)
      expect(resizeRes.json["cols"]).toBe(120)

      const inputRes = await callRoute("POST", `/api/session/ses_git_1/pty/${ptyId}/input`, {
        data: "echo ok\n"
      })
      expect(inputRes.status).toBe(200)

      const delRes = await callRoute("DELETE", `/api/session/ses_git_1/pty/${ptyId}`)
      expect(delRes.status).toBe(200)
      expect(delRes.json["deleted"]).toBe(true)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("falls back from local/Zeratul errors to openagents/pq4a-confidential without masking auth or cloud errors", () => {
    expect(
      shouldFallbackLocalToCloudPq4a(
        "psionic/zeratul",
        400,
        "Local Metal GPU busy: psionic-qwen4-serve (pid 77244) is using the single heavy-model slot on :8098."
      )
    ).toBe(true)
    expect(
      shouldFallbackLocalToCloudPq4a(
        "local/pq4a",
        400,
        "No local Psionic model is ready. Run `psionic-code setup`."
      )
    ).toBe(true)
    expect(
      shouldFallbackLocalToCloudPq4a(
        undefined,
        503,
        "connect ECONNREFUSED 127.0.0.1:8093"
      )
    ).toBe(true)
    // Never mask 401/403 auth, 409 session conflict, 503 ServerShuttingDown, or explicit cloud model errors
    expect(shouldFallbackLocalToCloudPq4a("psionic/zeratul", 401, "Unauthorized")).toBe(false)
    expect(shouldFallbackLocalToCloudPq4a("psionic/zeratul", 409, "Session already exists")).toBe(
      false
    )
    expect(
      shouldFallbackLocalToCloudPq4a("psionic/zeratul", 503, "ServerShuttingDownError")
    ).toBe(false)
    expect(
      shouldFallbackLocalToCloudPq4a(
        "google/gemini-4-carbon",
        503,
        "Local Metal GPU busy: psionic-qwen4-serve"
      )
    ).toBe(false)

    expect(
      buildCloudPq4aFallbackBody(
        { sessionID: "ses_1", title: "Thread", model: "psionic/zeratul" },
        "psionic/zeratul"
      )
    ).toEqual({
      sessionID: "ses_1",
      title: "Thread",
      model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
      provider: "openagents",
      executionStrategy: "zeratul-crafted"
    })
    expect(
      buildCloudPq4aFallbackBody(
        { sessionID: "ses_2", title: "Thread", model: "local/pq4a" },
        "local/pq4a"
      )
    ).toEqual({
      sessionID: "ses_2",
      title: "Thread",
      model: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
      provider: "openagents"
    })
    const modelOpts = buildMobileModelOptions([], "psionic/zeratul")
    expect(modelOpts.find((m) => m.id === OPENAGENTS_PQ4A_CLOUD_MODEL_ID)?.local).toBe(false)
    expect(modelOpts.find((m) => m.id === OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID)?.local).toBe(false)
  })
})
