import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"
import {
  fuzzyScoreClient,
  invokeMobileBridgeRpc,
  PSIONIC_MOBILE_RPC_METHODS,
  rankFuzzyMatchesClient
} from "../src/bridge.ts"
import {
  extractComposerTrigger,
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

    expect(uiPermissionToWire("ask")).toBe("ask")
    expect(uiPermissionToWire("auto-edit")).toBe("acceptEdits")
    expect(uiPermissionToWire("plan")).toBe("plan")
    expect(wirePermissionToUi("acceptEdits")).toBe("auto-edit")
    expect(wirePermissionToUi("plan")).toBe("plan")
    expect(wirePermissionToUi("ask")).toBe("ask")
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
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})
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
})
