import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

// @ts-expect-error ESM script module outside src/
import * as oaProject from "../../scripts/oa-project.mjs"

interface RecordedRequest {
  readonly method: string
  readonly url: string
  readonly pathname: string
  readonly headers: Record<string, string>
  readonly body: unknown
}

const makeMockFetch = (
  handler: (req: RecordedRequest) => { status?: number; body?: unknown }
) => {
  const calls: Array<RecordedRequest> = []
  const fetchImpl = async (input: string | URL, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input.toString()
    const parsedUrl = new URL(urlStr)
    const headers: Record<string, string> = {}
    if (init?.headers && typeof init.headers === "object") {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k.toLowerCase()] = String(v)
      }
    }
    let body: unknown = undefined
    if (typeof init?.body === "string" && init.body.length > 0) {
      body = JSON.parse(init.body)
    }
    const rec: RecordedRequest = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: urlStr,
      pathname: `${parsedUrl.pathname}${parsedUrl.search}`,
      headers,
      body
    }
    calls.push(rec)
    const out = handler(rec)
    const status = out.status ?? 200
    const text = JSON.stringify(out.body ?? {})
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
      json: async () => out.body ?? {}
    }
  }
  return { calls, fetchImpl }
}

const withTempDir = async (fn: (dir: string) => Promise<void> | void) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-project-cli-test-"))
  try {
    await fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe("oa-project CLI (scripts/oa-project.mjs)", () => {
  it("parses all subcommands, flags, and rejects invalid arguments", () => {
    assert.strictEqual(oaProject.parseCliArgs([]).kind, "help")
    assert.strictEqual(oaProject.parseCliArgs(["--help"]).kind, "help")

    const listParsed = oaProject.parseCliArgs([
      "--origin",
      "https://staging.openagents.com/",
      "list",
      "--team-id",
      "team_1",
      "--include-archived",
      "--json"
    ])
    assert.deepStrictEqual(listParsed, {
      kind: "list",
      origin: "https://staging.openagents.com/",
      asJson: true,
      teamId: "team_1",
      includeArchived: true
    })

    const updateParsed = oaProject.parseCliArgs([
      "update",
      "proj_psionic",
      "--goal",
      "Ship symbolic IR wave",
      "--instructions-file",
      "/tmp/inst.md",
      "--memory-file",
      "/tmp/MEMORY.md",
      "--plan-before-start",
      "false",
      "--max-threads",
      "4",
      "--allowed-paths",
      "psionic/**, coax/lib/gpu/**",
      "--forbidden-paths",
      "apps/**,src/client/**",
      "--max-fix-iterations",
      "3",
      "--daily-budget-usd",
      "18.5",
      "--pause",
      "--json"
    ])
    assert.strictEqual(updateParsed.kind, "update")
    assert.strictEqual(updateParsed.projectId, "proj_psionic")
    assert.strictEqual(updateParsed.goal, "Ship symbolic IR wave")
    assert.strictEqual(updateParsed.instructionsFile, "/tmp/inst.md")
    assert.strictEqual(updateParsed.memoryFile, "/tmp/MEMORY.md")
    assert.strictEqual(updateParsed.planBeforeStart, false)
    assert.strictEqual(updateParsed.maxThreads, 4)
    assert.deepStrictEqual(updateParsed.allowedPaths, ["psionic/**", "coax/lib/gpu/**"])
    assert.deepStrictEqual(updateParsed.forbiddenPaths, ["apps/**", "src/client/**"])
    assert.strictEqual(updateParsed.maxFixIterations, 3)
    assert.strictEqual(updateParsed.dailyBudgetUsd, 18.5)
    assert.strictEqual(updateParsed.paused, true)
    assert.strictEqual(updateParsed.asJson, true)

    const syncParsed = oaProject.parseCliArgs([
      "sync-spec",
      "proj_1",
      "docs/runbook.md",
      "--title",
      "Pilot Runbook",
      "--folder",
      "Specs",
      "--pin",
      "--id",
      "item_42"
    ])
    assert.strictEqual(syncParsed.kind, "sync-spec")
    assert.strictEqual(syncParsed.projectId, "proj_1")
    assert.strictEqual(syncParsed.filePath, "docs/runbook.md")
    assert.strictEqual(syncParsed.title, "Pilot Runbook")
    assert.strictEqual(syncParsed.folder, "Specs")
    assert.strictEqual(syncParsed.pinned, true)
    assert.strictEqual(syncParsed.id, "item_42")

    const routineUpsert = oaProject.parseCliArgs([
      "routine",
      "upsert",
      "proj_1",
      "--name",
      "Nightly Sweep",
      "--schedule",
      "Every night at 2:00 AM",
      "--cron",
      "0 2 * * *",
      "--timezone",
      "America/Chicago",
      "--prompt",
      "Check failing PRs",
      "--enabled",
      "true",
      "--id",
      "rt_1"
    ])
    assert.strictEqual(routineUpsert.kind, "routine-upsert")
    assert.strictEqual(routineUpsert.cron, "0 2 * * *")
    assert.strictEqual(routineUpsert.timezone, "America/Chicago")
    assert.strictEqual(routineUpsert.enabled, true)

    const msgParsed = oaProject.parseCliArgs([
      "message",
      "proj_1",
      "Launch",
      "wave",
      "1",
      "--skip-plan",
      "--target",
      "desktop",
      "--host-id",
      "host_4080"
    ])
    assert.strictEqual(msgParsed.kind, "message")
    assert.strictEqual(msgParsed.text, "Launch wave 1")
    assert.strictEqual(msgParsed.skipPlan, true)
    assert.strictEqual(msgParsed.target, "desktop")
    assert.strictEqual(msgParsed.hostId, "host_4080")

    const waveParsed = oaProject.parseCliArgs([
      "launch-wave",
      "proj_psionic",
      "--issues",
      "#14155, 14163, 14154, 14155",
      "--repo",
      "OpenAgentsInc/openagents",
      "--target",
      "cloud",
      "--branch-prefix",
      "oa/psionic"
    ])
    assert.strictEqual(waveParsed.kind, "launch-wave")
    assert.deepStrictEqual(waveParsed.issues, [14155, 14163, 14154])
    assert.strictEqual(waveParsed.branchPrefix, "oa/psionic")

    // Conflicting & invalid arguments throw cleanly
    assert.throws(() => oaProject.parseCliArgs(["update", "proj_1", "--pause", "--resume"]), /both --pause and --resume/i)
    assert.throws(() => oaProject.parseCliArgs(["update", "proj_1"]), /at least one setting/i)
    assert.throws(() => oaProject.parseCliArgs(["update", "proj_1", "--plan-before-start", "maybe"]), /Invalid boolean/i)
    assert.throws(() => oaProject.parseCliArgs(["spawn", "proj_1", "--title", "T", "--prompt", "P", "--target", "mars"]), /Invalid --target/i)
    assert.throws(() => oaProject.parseCliArgs(["launch-wave", "proj_1", "--issues", "abc"]), /Invalid issue number/i)
  })

  it("resolves auth from env vars and bridge.env with strict secret safety", async () => {
    await withTempDir((dir) => {
      const envFile = path.join(dir, "bridge.env")
      const fileToken = "oa_at_super_secret_bridge_token_999"
      fs.writeFileSync(
        envFile,
        [
          "# Bridge config",
          'OA_DESKTOP_ORIGIN="https://bridge.openagents.com/"',
          `OA_DESKTOP_TOKEN="${fileToken}"`
        ].join("\n"),
        "utf8"
      )

      // 1. Falls back to bridge.env when env vars are unset
      const fromFile = oaProject.resolveAuthConfig({ env: {}, envFile })
      assert.strictEqual(fromFile.origin, "https://bridge.openagents.com")
      assert.strictEqual(fromFile.authKind, "bearer")
      assert.strictEqual(fromFile.headers.authorization, `Bearer ${fileToken}`)

      // 2. Env OA_SESSION_COOKIE overrides bridge.env token and wraps with oa_session=
      const rawCookie = "eyJzdWIiOiJhY2N0XzEifQ.sig_secret_cookie_123"
      const fromCookie = oaProject.resolveAuthConfig({
        origin: "https://custom.openagents.com/",
        env: { OA_SESSION_COOKIE: rawCookie },
        envFile
      })
      assert.strictEqual(fromCookie.origin, "https://custom.openagents.com")
      assert.strictEqual(fromCookie.authKind, "cookie")
      assert.strictEqual(fromCookie.headers.cookie, `oa_session=${rawCookie}`)

      // 3. Pre-formatted oa_session=... cookie is preserved without double prefixing
      const fromFullCookie = oaProject.resolveAuthConfig({
        env: {
          OA_CONTROL_PLANE_ORIGIN: "http://127.0.0.1:5173/",
          OA_SESSION_COOKIE: `oa_session=${rawCookie}`
        },
        envFile
      })
      assert.strictEqual(fromFullCookie.origin, "http://127.0.0.1:5173")
      assert.strictEqual(fromFullCookie.headers.cookie, `oa_session=${rawCookie}`)

      // 4. Env OA_DESKTOP_TOKEN takes precedence over OA_SESSION_COOKIE & bridge.env
      const envToken = "oa_at_env_priority_token_777"
      const fromEnvToken = oaProject.resolveAuthConfig({
        env: {
          OA_DESKTOP_TOKEN: envToken,
          OA_SESSION_COOKIE: rawCookie
        },
        envFile
      })
      assert.strictEqual(fromEnvToken.origin, "https://bridge.openagents.com")
      assert.strictEqual(fromEnvToken.headers.authorization, `Bearer ${envToken}`)

      // 5. Missing credentials fail without leaking anything
      assert.throws(
        () => oaProject.resolveAuthConfig({ env: {}, envFile: path.join(dir, "missing.env") }),
        /No OpenAgents credentials found/
      )
    })
  })

  it("builds structured isolated wave prompts with verification instructions", () => {
    const prompts = oaProject.buildWavePrompts({
      issues: "14155,14163,14154",
      repo: "OpenAgentsInc/openagents",
      branchPrefix: "oa/psionic",
      target: "cloud",
      effort: "high"
    })
    assert.strictEqual(prompts.length, 3)
    assert.strictEqual(prompts[0].issueNumber, 14155)
    assert.strictEqual(prompts[0].branchName, "oa/psionic-14155")
    assert.strictEqual(prompts[0].executionTarget, "cloud")
    assert.strictEqual(prompts[0].effort, "high")
    assert.include(prompts[0].prompt, "https://github.com/OpenAgentsInc/openagents/issues/14155")
    assert.include(prompts[0].prompt, "psionic/check.sh --only <UNIT>")
    assert.include(prompts[0].prompt, "coax mutate")
    assert.include(prompts[0].prompt, "Closes #14155")
    assert.strictEqual(prompts[1].branchName, "oa/psionic-14163")
    assert.strictEqual(prompts[2].branchName, "oa/psionic-14154")
  })

  it("drives list, status, update (guardrails + memory-file), sync-spec (idempotent upsert), routines, message, spawn, and launch-wave over mock fetch", async () => {
    await withTempDir(async (dir) => {
      const secretToken = "oa_at_never_print_this_secret_token_xyz"
      const instructionsPath = path.join(dir, "INSTRUCTIONS.md")
      const memoryPath = path.join(dir, "MEMORY.md")
      const specPath = path.join(dir, "pilot-runbook.md")
      const routinePromptPath = path.join(dir, "routine.txt")
      fs.writeFileSync(instructionsPath, "Stay inside psionic/** at all times.\n", "utf8")
      fs.writeFileSync(memoryPath, "# Project Memory\n- Always run coax mutate.\n", "utf8")
      fs.writeFileSync(specPath, "# Autonomous Psionic Sprint #1\nWave 1 issues: #14155, #14154.\n", "utf8")
      fs.writeFileSync(routinePromptPath, "Audit open Psionic PRs and summarize receipts.", "utf8")

      const libraryStore: Array<{ id: string; title: string; folder: string; pinned: boolean }> = []

      const { calls, fetchImpl } = makeMockFetch((req) => {
        if (req.method === "GET" && req.pathname === "/api/projects") {
          return {
            body: {
              projects: [
                {
                  id: "proj_psionic",
                  name: "Psionic",
                  githubRepo: "OpenAgentsInc/openagents",
                  repos: [{ slug: "OpenAgentsInc/openagents" }],
                  goal: "Autonomous ML/GPU compiler pilot",
                  planBeforeStart: true,
                  maxConcurrentThreads: 3,
                  paused: false
                }
              ]
            }
          }
        }
        if (req.method === "GET" && req.pathname === "/api/projects/proj_psionic/workspace") {
          return {
            body: {
              workspace: {
                project: {
                  id: "proj_psionic",
                  name: "Psionic",
                  githubRepo: "OpenAgentsInc/openagents",
                  repos: [{ slug: "OpenAgentsInc/openagents" }],
                  goal: "Autonomous ML/GPU compiler pilot",
                  planBeforeStart: true,
                  maxConcurrentThreads: 3,
                  coordinatorEffort: "low",
                  threadEffort: "high",
                  paused: false,
                  allowedPathGlobs: ["psionic/**"],
                  forbiddenPathGlobs: ["apps/**"],
                  maxFixIterationsPerPr: 3,
                  dailyBudgetUsd: 25
                },
                threads: [
                  {
                    conversationId: "conv_1",
                    title: "Issue #14155",
                    branchName: "oa/psionic-14155",
                    executionTarget: "cloud",
                    triageState: "working",
                    triageSummary: "Running coax mutate"
                  },
                  {
                    conversationId: "conv_2",
                    title: "Issue #14154",
                    branchName: "oa/psionic-14154",
                    executionTarget: "desktop",
                    desktopHostId: "coderos-4080",
                    triageState: "waiting_on_user",
                    blockedQuestion: "Approve epilogue rewrite table?"
                  }
                ],
                pullRequests: [
                  {
                    id: "pr_1",
                    repoSlug: "OpenAgentsInc/openagents",
                    prNumber: 14200,
                    title: "Symbolic index simplification",
                    branchName: "oa/psionic-14155",
                    status: "open",
                    ciPassed: 2,
                    ciInProgress: 0,
                    ciFailed: 0
                  }
                ],
                routines: [
                  {
                    id: "rt_sweep",
                    name: "Psionic Backlog Sweep",
                    scheduleLabel: "Daily at 08:00 UTC",
                    cronExpression: "0 8 * * *",
                    timezone: "UTC",
                    enabled: true,
                    nextRunAtMs: Date.UTC(2026, 10, 30, 8, 0, 0),
                    lastStatus: "scheduled"
                  }
                ],
                libraryItems: [...libraryStore]
              }
            }
          }
        }
        if (req.method === "PATCH" && req.pathname === "/api/projects/proj_psionic") {
          return {
            body: {
              project: {
                id: "proj_psionic",
                name: "Psionic",
                ...(req.body as Record<string, unknown>)
              }
            }
          }
        }
        if (req.method === "PUT" && req.pathname === "/api/projects/proj_psionic/memory") {
          return {
            body: {
              project: {
                id: "proj_psionic",
                name: "Psionic",
                memoryDoc: (req.body as { text: string }).text
              }
            }
          }
        }
        if (req.method === "POST" && req.pathname === "/api/projects/proj_psionic/library") {
          const b = req.body as { id?: string; title: string; folder?: string; pinned?: boolean }
          const id = b.id || `lib_${libraryStore.length + 1}`
          const existingIdx = libraryStore.findIndex((x) => x.id === id)
          const item = {
            id,
            title: b.title,
            folder: b.folder || "Specs",
            pinned: Boolean(b.pinned)
          }
          if (existingIdx >= 0) libraryStore[existingIdx] = item
          else libraryStore.push(item)
          return { status: 201, body: { item } }
        }
        if (req.method === "POST" && req.pathname === "/api/projects/proj_psionic/routines") {
          const b = req.body as { id?: string; name: string; scheduleLabel?: string; enabled?: boolean }
          return {
            status: 201,
            body: {
              routine: {
                id: b.id || "rt_new_1",
                name: b.name,
                scheduleLabel: b.scheduleLabel || "Daily",
                enabled: b.enabled ?? true
              }
            }
          }
        }
        if (req.method === "PATCH" && req.pathname === "/api/projects/proj_psionic/routines/rt_sweep") {
          const b = req.body as { enabled: boolean }
          return {
            body: {
              routine: {
                id: "rt_sweep",
                name: "Psionic Backlog Sweep",
                enabled: b.enabled
              }
            }
          }
        }
        if (req.method === "POST" && req.pathname === "/api/projects/proj_psionic/routines/rt_sweep/run") {
          return {
            body: {
              thread: {
                conversationId: "conv_routine_run_1",
                title: "Psionic Backlog Sweep (Routine)",
                branchName: "oa/psionic-backlog-sweep"
              }
            }
          }
        }
        if (req.method === "POST" && req.pathname === "/api/projects/proj_psionic/coordinator/message") {
          return {
            body: {
              action: "spawned_threads",
              coordinatorConversationId: "coord_1",
              summary: "Started Wave 1 threads",
              spawnedThreadIds: ["conv_wave_1"]
            }
          }
        }
        if (req.method === "POST" && req.pathname === "/api/projects/proj_psionic/threads") {
          const b = req.body as { title: string; branchName?: string; executionTarget?: string }
          return {
            status: 201,
            body: {
              thread: {
                conversationId: `conv_${b.branchName || "thread"}`,
                title: b.title,
                branchName: b.branchName || "oa/task",
                executionTarget: b.executionTarget || "cloud",
                triageState: "working"
              }
            }
          }
        }
        return { status: 404, body: { error: `Unexpected route ${req.method} ${req.pathname}` } }
      })

      const run = async (argv: Array<string>) => {
        let out = ""
        let err = ""
        const code = await oaProject.runOaProjectCli(argv, {
          env: {
            OA_CONTROL_PLANE_ORIGIN: "https://openagents.com",
            OA_DESKTOP_TOKEN: secretToken
          },
          envFile: path.join(dir, "nonexistent.env"),
          fetchImpl,
          stdout: (s: string) => {
            out += s
          },
          stderr: (s: string) => {
            err += s
          }
        })
        assert.notInclude(out, secretToken, "stdout must never leak auth secret")
        assert.notInclude(err, secretToken, "stderr must never leak auth secret")
        return { code, out, err }
      }

      // 1. list
      const listRes = await run(["list"])
      assert.strictEqual(listRes.code, 0)
      assert.include(listRes.out, "proj_psionic")
      assert.include(listRes.out, "Psionic")

      // 2. status
      const statusRes = await run(["status", "proj_psionic"])
      assert.strictEqual(statusRes.code, 0)
      assert.include(statusRes.out, "Autonomous ML/GPU compiler pilot")
      assert.include(statusRes.out, "[waiting_on_user]")
      assert.include(statusRes.out, "[working]")
      assert.include(statusRes.out, "OpenAgentsInc/openagents#14200")
      assert.include(statusRes.out, "Psionic Backlog Sweep")
      assert.include(statusRes.out, "2026-11-30T08:00:00Z")
      assert.include(statusRes.out, "dailyBudgetUsd=$25")

      // 3. update with guardrails + instructions-file + memory-file
      calls.length = 0
      const updateRes = await run([
        "update",
        "proj_psionic",
        "--goal",
        "Complete Wave 1",
        "--instructions-file",
        instructionsPath,
        "--memory-file",
        memoryPath,
        "--plan-before-start",
        "false",
        "--max-threads",
        "5",
        "--allowed-paths",
        "psionic/**,coax/lib/gpu/**",
        "--forbidden-paths",
        "apps/**,src/client/**",
        "--max-fix-iterations",
        "3",
        "--daily-budget-usd",
        "40",
        "--resume",
        "--json"
      ])
      assert.strictEqual(updateRes.code, 0)
      assert.strictEqual(calls.length, 2)
      assert.strictEqual(calls[0]!.method, "PATCH")
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic")
      assert.deepStrictEqual(calls[0]!.body, {
        goal: "Complete Wave 1",
        instructions: "Stay inside psionic/** at all times.\n",
        planBeforeStart: false,
        maxConcurrentThreads: 5,
        allowedPathGlobs: ["psionic/**", "coax/lib/gpu/**"],
        forbiddenPathGlobs: ["apps/**", "src/client/**"],
        maxFixIterationsPerPr: 3,
        dailyBudgetUsd: 40,
        paused: false
      })
      assert.strictEqual(calls[1]!.method, "PUT")
      assert.strictEqual(calls[1]!.pathname, "/api/projects/proj_psionic/memory")
      assert.deepStrictEqual(calls[1]!.body, {
        mode: "replace",
        text: "# Project Memory\n- Always run coax mutate.\n"
      })

      // 4. sync-spec creates first, then updates in place by matching title without duplicating!
      calls.length = 0
      const sync1 = await run([
        "sync-spec",
        "proj_psionic",
        specPath,
        "--title",
        "Pilot Runbook — Autonomous Psionic Sprint #1",
        "--folder",
        "Specs",
        "--pin",
        "--json"
      ])
      assert.strictEqual(sync1.code, 0)
      assert.strictEqual(calls.length, 2)
      assert.strictEqual(calls[0]!.method, "GET")
      assert.strictEqual(calls[1]!.method, "POST")
      assert.strictEqual(calls[1]!.pathname, "/api/projects/proj_psionic/library")
      const sync1Body = calls[1]!.body as Record<string, unknown>
      assert.strictEqual(sync1Body["id"], undefined)
      assert.strictEqual(sync1Body["kind"], "upload")
      assert.strictEqual(sync1Body["folder"], "Specs")
      assert.strictEqual(sync1Body["pinned"], true)
      assert.strictEqual(sync1Body["mimeType"], "text/markdown")
      const firstId = (JSON.parse(sync1.out) as { item: { id: string } }).item.id
      assert.strictEqual(firstId, "lib_1")

      // Second sync with updated file content -> matches existing title & reuses lib_1!
      fs.writeFileSync(specPath, "# Autonomous Psionic Sprint #1 (Rev 2)\nUpdated.\n", "utf8")
      calls.length = 0
      const sync2 = await run([
        "sync-spec",
        "proj_psionic",
        specPath,
        "--title",
        "Pilot Runbook — Autonomous Psionic Sprint #1",
        "--folder",
        "Specs",
        "--pin",
        "--json"
      ])
      assert.strictEqual(sync2.code, 0)
      assert.strictEqual(calls[1]!.method, "POST")
      assert.strictEqual((calls[1]!.body as { id?: string }).id, "lib_1")
      assert.strictEqual(libraryStore.length, 1)
      assert.strictEqual((JSON.parse(sync2.out) as { updated: boolean }).updated, true)

      // 5. routine upsert / enable / disable / run / list
      calls.length = 0
      const rtUpsert = await run([
        "routine",
        "upsert",
        "proj_psionic",
        "--name",
        "Psionic Backlog Sweep",
        "--schedule",
        "Daily at 08:00 UTC",
        "--cron",
        "0 8 * * *",
        "--timezone",
        "UTC",
        "--prompt-file",
        routinePromptPath,
        "--enabled",
        "false"
      ])
      assert.strictEqual(rtUpsert.code, 0)
      assert.strictEqual(calls[0]!.method, "POST")
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic/routines")
      assert.deepStrictEqual(calls[0]!.body, {
        name: "Psionic Backlog Sweep",
        scheduleLabel: "Daily at 08:00 UTC",
        cronExpression: "0 8 * * *",
        timezone: "UTC",
        prompt: "Audit open Psionic PRs and summarize receipts.",
        enabled: false
      })

      calls.length = 0
      const rtEnable = await run(["routine", "enable", "proj_psionic", "rt_sweep"])
      assert.strictEqual(rtEnable.code, 0)
      assert.strictEqual(calls[0]!.method, "PATCH")
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic/routines/rt_sweep")
      assert.deepStrictEqual(calls[0]!.body, { enabled: true })

      calls.length = 0
      const rtDisable = await run(["routine", "disable", "proj_psionic", "rt_sweep"])
      assert.strictEqual(rtDisable.code, 0)
      assert.deepStrictEqual(calls[0]!.body, { enabled: false })

      calls.length = 0
      const rtRun = await run(["routine", "run", "proj_psionic", "rt_sweep", "--json"])
      assert.strictEqual(rtRun.code, 0)
      assert.strictEqual(calls[0]!.method, "POST")
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic/routines/rt_sweep/run")
      assert.include(rtRun.out, "conv_routine_run_1")

      // 6. message --skip-plan
      calls.length = 0
      const msgRes = await run([
        "message",
        "proj_psionic",
        "Start Wave 1 on cloud",
        "--skip-plan",
        "--target",
        "cloud"
      ])
      assert.strictEqual(msgRes.code, 0)
      assert.strictEqual(calls[0]!.method, "POST")
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic/coordinator/message")
      assert.deepStrictEqual(calls[0]!.body, {
        text: "Start Wave 1 on cloud",
        skipPlan: true,
        executionTarget: "cloud"
      })

      // 7. launch-wave --issues 14155,14154
      calls.length = 0
      const waveRes = await run([
        "launch-wave",
        "proj_psionic",
        "--issues",
        "14155,14154",
        "--repo",
        "OpenAgentsInc/openagents",
        "--target",
        "cloud",
        "--branch-prefix",
        "oa/psionic",
        "--json"
      ])
      assert.strictEqual(waveRes.code, 0)
      assert.strictEqual(calls.length, 2)
      assert.strictEqual(calls[0]!.pathname, "/api/projects/proj_psionic/threads")
      assert.strictEqual((calls[0]!.body as { branchName: string }).branchName, "oa/psionic-14155")
      assert.strictEqual((calls[0]!.body as { executionTarget: string }).executionTarget, "cloud")
      assert.include((calls[0]!.body as { prompt: string }).prompt, "#14155")
      assert.strictEqual((calls[1]!.body as { branchName: string }).branchName, "oa/psionic-14154")
      assert.include((calls[1]!.body as { prompt: string }).prompt, "#14154")
      const waveJson = JSON.parse(waveRes.out) as { spawned: Array<{ issueNumber: number }> }
      assert.deepStrictEqual(
        waveJson.spawned.map((s) => s.issueNumber),
        [14155, 14154]
      )
    })
  })

  it("redacts tokens and session cookies even if an API error echoes them", async () => {
    const secretCookie = "eyJzdWIiOiJhY2N0XzEifQ.top_secret_cookie_sig"
    const { fetchImpl } = makeMockFetch(() => ({
      status: 401,
      body: { error: `Invalid credentials oa_session=${secretCookie} Bearer tok_leak_123456` }
    }))
    let out = ""
    let err = ""
    const code = await oaProject.runOaProjectCli(["list"], {
      env: { OA_SESSION_COOKIE: secretCookie },
      envFile: "/nonexistent/bridge.env",
      fetchImpl,
      stdout: (s: string) => {
        out += s
      },
      stderr: (s: string) => {
        err += s
      }
    })
    assert.strictEqual(code, 1)
    assert.strictEqual(out, "")
    assert.notInclude(err, secretCookie)
    assert.notInclude(err, "tok_leak_123456")
    assert.include(err, "[REDACTED]")
  })

  it("executes full project lifecycle directly against live in-memory ApiRoutes schemas", async () => {
    const secret = "oa-project-cli-live-routes-secret-0123456789!"
    const baseStores = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: secret,
          apiTokens: new Map(),
          defaultDevAccount: "acct_cli_dev"
        })
      ),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      WorkerBackend.layerUnattached(),
      WorkspaceService.layerFromEnv,
      DesktopHostHub.layerMemory,
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
    )
    const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
    const fullServices = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

    const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(fullServices),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(testLayer)
    try {
      const token = signSessionToken(
        { accountId: "acct_cli_owner", kind: "person", label: "Owner", email: "owner@openagents.com" },
        secret
      )
      const fetchViaRouter = async (input: string | URL, init?: RequestInit) => {
        const req = new Request(typeof input === "string" ? input : input.toString(), init)
        return handler(req)
      }

      // Seed one real project through POST /api/projects
      const createRes = await handler(
        new Request("http://127.0.0.1/api/projects", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            name: "Psionic Pilot",
            githubRepo: "OpenAgentsInc/openagents",
            planBeforeStart: true
          })
        })
      )
      assert.strictEqual(createRes.status, 200)
      const created = (await createRes.json()) as { project: { id: string } }
      const projectId = created.project.id

      await withTempDir(async (dir) => {
        const memPath = path.join(dir, "MEMORY.md")
        const specPath = path.join(dir, "sprint-1.md")
        fs.writeFileSync(memPath, "# Memory\n- Zero surviving mutants.\n", "utf8")
        fs.writeFileSync(specPath, "# Sprint 1\nScope #14155 and #14154.\n", "utf8")

        const run = async (argv: Array<string>) => {
          let out = ""
          let err = ""
          const code = await oaProject.runOaProjectCli(argv, {
            env: {
              OA_CONTROL_PLANE_ORIGIN: "http://127.0.0.1",
              OA_DESKTOP_TOKEN: token
            },
            envFile: path.join(dir, "missing.env"),
            fetchImpl: fetchViaRouter,
            stdout: (s: string) => {
              out += s
            },
            stderr: (s: string) => {
              err += s
            }
          })
          return { code, out, err }
        }

        // list
        const listRes = await run(["list", "--json"])
        assert.strictEqual(listRes.code, 0, listRes.err)
        assert.strictEqual(
          (JSON.parse(listRes.out) as { projects: Array<{ id: string }> }).projects[0]?.id,
          projectId
        )

        // update + memory-file
        const updRes = await run([
          "update",
          projectId,
          "--goal",
          "Ship Psionic Wave 1",
          "--memory-file",
          memPath,
          "--max-threads",
          "3",
          "--plan-before-start",
          "false",
          "--json"
        ])
        assert.strictEqual(updRes.code, 0, updRes.err)
        const updBody = JSON.parse(updRes.out) as {
          project: { goal: string; memoryDoc: string; maxConcurrentThreads: number; planBeforeStart: boolean }
        }
        assert.strictEqual(updBody.project.goal, "Ship Psionic Wave 1")
        assert.include(updBody.project.memoryDoc, "Zero surviving mutants")
        assert.strictEqual(updBody.project.maxConcurrentThreads, 3)
        assert.strictEqual(updBody.project.planBeforeStart, false)

        // sync-spec twice -> idempotent update on same Library item ID
        const spec1 = await run(["sync-spec", projectId, specPath, "--title", "Sprint 1", "--pin", "--json"])
        assert.strictEqual(spec1.code, 0, spec1.err)
        const item1 = (JSON.parse(spec1.out) as { item: { id: string; pinned: boolean } }).item
        assert.strictEqual(item1.pinned, true)

        fs.writeFileSync(specPath, "# Sprint 1 Rev 2\nUpdated content.\n", "utf8")
        const spec2 = await run(["sync-spec", projectId, specPath, "--title", "Sprint 1", "--json"])
        assert.strictEqual(spec2.code, 0, spec2.err)
        const item2 = (JSON.parse(spec2.out) as { item: { id: string; pinned: boolean; content: string } }).item
        assert.strictEqual(item2.id, item1.id)
        assert.strictEqual(item2.pinned, true)
        assert.include(item2.content, "Rev 2")

        // routine upsert -> disable -> enable -> run
        const rt1 = await run([
          "routine",
          "upsert",
          projectId,
          "--name",
          "Backlog Sweep",
          "--schedule",
          "Every morning",
          "--cron",
          "0 9 * * *",
          "--prompt",
          "Check open issues",
          "--json"
        ])
        assert.strictEqual(rt1.code, 0, rt1.err)
        const routineId = (JSON.parse(rt1.out) as { routine: { id: string } }).routine.id

        const rtDis = await run(["routine", "disable", projectId, routineId, "--json"])
        assert.strictEqual(rtDis.code, 0, rtDis.err)
        assert.strictEqual((JSON.parse(rtDis.out) as { routine: { enabled: boolean } }).routine.enabled, false)

        const rtEn = await run(["routine", "enable", projectId, routineId, "--json"])
        assert.strictEqual(rtEn.code, 0, rtEn.err)
        assert.strictEqual((JSON.parse(rtEn.out) as { routine: { enabled: boolean } }).routine.enabled, true)

        const rtRun = await run(["routine", "run", projectId, routineId, "--json"])
        assert.strictEqual(rtRun.code, 0, rtRun.err)
        assert.isString((JSON.parse(rtRun.out) as { thread: { conversationId: string } }).thread.conversationId)

        // spawn + launch-wave + status
        const waveRes = await run([
          "launch-wave",
          projectId,
          "--issues",
          "14155,14154",
          "--branch-prefix",
          "oa/psionic",
          "--json"
        ])
        assert.strictEqual(waveRes.code, 0, waveRes.err)
        const waveOut = JSON.parse(waveRes.out) as { spawned: Array<{ branchName: string }> }
        assert.deepStrictEqual(
          waveOut.spawned.map((s) => s.branchName),
          ["oa/psionic-14155", "oa/psionic-14154"]
        )

        const statusRes = await run(["status", projectId])
        assert.strictEqual(statusRes.code, 0, statusRes.err)
        assert.include(statusRes.out, "Psionic Pilot")
        assert.include(statusRes.out, "oa/psionic-14155")
        assert.include(statusRes.out, "oa/psionic-14154")
        assert.include(statusRes.out, "Backlog Sweep")
        assert.include(statusRes.out, "Specs/Sprint 1 [pinned]")
      })
    } finally {
      await dispose()
    }
  })
})
