import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import type {
  TBenchActiveContainerSession,
  TBenchRuntimeInfo,
  TBenchTaskDescriptor,
  TBenchVerificationResult
} from "@openagentsinc/agent/tbench/index.ts"
import {
  TBENCH_WORKBENCH_CATALOG_SCHEMA,
  TBENCH_WORKBENCH_PREWARM_SCHEMA,
  TBENCH_WORKBENCH_TELEMETRY_SCHEMA
} from "@openagentsinc/shared/tbench-workbench.ts"
import type { TBenchControllerLike } from "../src/capabilities/tbench.types.ts"
import { PsionicDaemonServer } from "../src/server/index.ts"
import { makeChatSessionDriver } from "../src/server/sessionDriver.ts"
import { TBenchWorkbenchService } from "../src/server/tbenchWorkbenchRoutes.ts"

const FAKE_RUNTIME: TBenchRuntimeInfo = {
  dockerBin: "docker",
  dockerHost: "unix:///tmp/fake-colima.sock",
  endpointLabel: "colima:oa-agent0",
  serverVersion: "27.5.1",
  osArch: "linux/arm64",
  startedColimaProfile: null
}

function makeFakeTask(slug: string, suite: "tb4" | "tb2" = "tb4"): TBenchTaskDescriptor {
  return {
    id: `${suite}:${slug}`,
    slug,
    suite,
    suiteLabel: suite === "tb4" ? "TB 4.1" : "TB 2.0",
    taskDir: `/tmp/fake-tbench/${slug}`,
    name: slug,
    version: "1.0",
    description: slug,
    category: "Security",
    subcategory: "crypto",
    difficulty: "medium",
    tags: [],
    artifacts: [],
    dockerImage: null,
    hasEnvironmentDockerfile: true,
    verifierEnvironmentMode: "separate",
    hasSeparateVerifierDockerfile: false,
    hasVerifyScript: true,
    cpus: 2,
    gpus: 0,
    gpuTypes: [],
    memoryMb: 4096,
    buildTimeoutSec: 300,
    agentTimeoutSec: 420,
    verifierTimeoutSec: 180,
    ch247Split: suite === "tb4" ? "tb41_dev" : "tb2_anchor12_dev",
    instruction: `Solve ${slug}`
  }
}

describe("TBenchWorkbenchService HTTP routes & prewarmer", () => {
  it("reports curated 15-task catalog with accurate warm/cold Docker image detection", async () => {
    const svc = new TBenchWorkbenchService({
      ensureRuntime: async () => FAKE_RUNTIME,
      discoverCatalog: () => [
        makeFakeTask("interleaved-vigenere", "tb4"),
        makeFakeTask("uefi-bootkit", "tb4"),
        makeFakeTask("db-wal-recovery", "tb2")
      ],
      runCommand: async ({ args }) => {
        if (args[0] === "images") {
          const out = [
            "oa-tbench/interleaved-vigenere\t580d40454e28\t215MB",
            "oa-tbench-verifier/interleaved-vigenere\t1b930f99785a\t735MB",
            "oa-tbench/db-wal-recovery\taabbccddeeff\t180MB"
          ].join("\n")
          return {
            exitCode: 0,
            timedOut: false,
            durationMs: 12,
            stdout: out,
            stderr: "",
            combined: out
          }
        }
        return { exitCode: 0, timedOut: false, durationMs: 5, stdout: "", stderr: "", combined: "" }
      }
    })

    const res = await svc.handleRequest(
      new Request("http://127.0.0.1:4190/api/tbench/workbench/tasks", { method: "GET" })
    )
    expect(res).not.toBeNull()
    expect(res!.status).toBe(200)
    const body = (await res!.json()) as {
      schema: string
      runtimeReady: boolean
      runtimeEndpoint: string
      warmCount: number
      totalCount: number
      starterPresetSlugs: string[]
      tasks: Array<{ slug: string; warmStatus: string; imageSizeLabel?: string }>
    }

    expect(body.schema).toBe(TBENCH_WORKBENCH_CATALOG_SCHEMA)
    expect(body.runtimeReady).toBe(true)
    expect(body.runtimeEndpoint).toBe("colima:oa-agent0")
    expect(body.totalCount).toBe(15)
    expect(body.warmCount).toBe(2)
    expect(body.starterPresetSlugs).toHaveLength(6)

    const vig = body.tasks.find((t) => t.slug === "interleaved-vigenere")
    const uefi = body.tasks.find((t) => t.slug === "uefi-bootkit")
    expect(vig?.warmStatus).toBe("warm")
    expect(vig?.imageSizeLabel).toBe("215MB")
    expect(uefi?.warmStatus).toBe("cold")
  })

  it("prewarms requested slugs via POST /api/tbench/workbench/prewarm and updates status", async () => {
    const warmed: string[] = []
    const svc = new TBenchWorkbenchService({
      ensureRuntime: async () => FAKE_RUNTIME,
      discoverCatalog: () => [
        makeFakeTask("interleaved-vigenere", "tb4"),
        makeFakeTask("uefi-bootkit", "tb4")
      ],
      ensureTaskImage: async ({ task }) => {
        warmed.push(task.slug)
        return { imageTag: `oa-tbench/${task.slug}:deadbeef`, source: "built" }
      }
    })

    const res = await svc.handleRequest(
      new Request("http://127.0.0.1:4190/api/tbench/workbench/prewarm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slugs: ["interleaved-vigenere", "uefi-bootkit"],
          includeVerifier: false,
          wait: true
        })
      })
    )
    expect(res!.status).toBe(200)
    const job = (await res!.json()) as {
      schema: string
      active: boolean
      warmCount: number
      totalCount: number
      tasks: Array<{ slug: string; status: string }>
    }
    expect(job.schema).toBe(TBENCH_WORKBENCH_PREWARM_SCHEMA)
    expect(job.active).toBe(false)
    expect(job.warmCount).toBe(2)
    expect(job.totalCount).toBe(2)
    expect(warmed.sort()).toEqual(["interleaved-vigenere", "uefi-bootkit"])

    const statusRes = await svc.handleRequest(
      new Request("http://127.0.0.1:4190/api/tbench/workbench/prewarm/status", { method: "GET" })
    )
    expect(statusRes!.status).toBe(200)
  })

  it("serves session telemetry via GET /api/tbench/workbench/session/:id", async () => {
    const svc = new TBenchWorkbenchService()
    svc.upsertSessionTelemetry("sess-42", {
      activeTaskSlug: "layout-config-recreation",
      containerState: "verified",
      passed: true,
      reward: 1,
      criteriaPassed: 10,
      criteriaTotal: 12,
      s1Rounds: 14,
      s2Escalations: 1,
      gaListCostUsd: 0.1425,
      dragoonCompactAccepted: 3,
      dragoonCompactFallback: 1,
      duplicateProbesBlocked: 5,
      prefixCacheHitPct: 74.2
    })

    const res = await svc.handleRequest(
      new Request("http://127.0.0.1:4190/api/tbench/workbench/session/sess-42", { method: "GET" })
    )
    expect(res!.status).toBe(200)
    const data = (await res!.json()) as Record<string, unknown>
    expect(data["schema"]).toBe(TBENCH_WORKBENCH_TELEMETRY_SCHEMA)
    expect(data["activeTaskSlug"]).toBe("layout-config-recreation")
    expect(data["criteriaPassed"]).toBe(10)
    expect(data["criteriaTotal"]).toBe(12)
    expect(data["prefixCacheHitPct"]).toBe(74.2)
  })
})

describe("sessionDriver chat-centric /tbench and bare tbench integration", () => {
  it("handles bare `tbench` picker, `/tbench <slug>` launch + auto-verify telemetry, and container dispose", async () => {
    const workbench = new TBenchWorkbenchService({
      ensureRuntime: async () => FAKE_RUNTIME,
      discoverCatalog: () => [makeFakeTask("interleaved-vigenere", "tb4")],
      runCommand: async () => {
        const out = "oa-tbench/interleaved-vigenere\t580d40454e28\t215MB\n"
        return {
          exitCode: 0,
          timedOut: false,
          durationMs: 4,
          stdout: out,
          stderr: "",
          combined: out
        }
      }
    })

    let activeSession: TBenchActiveContainerSession | null = null
    let stoppedCount = 0
    const mockVerification: TBenchVerificationResult = {
      passed: true,
      reward: 1,
      exitCode: 0,
      timedOut: false,
      durationMs: 1200,
      mode: "separate",
      testsPassed: 6,
      testsTotal: 6,
      criteria: [],
      outputTail: "6 passed",
      verifiedAtMs: Date.now()
    }

    const fakeController: TBenchControllerLike = {
      listAutocompleteTasks: () => [],
      getFooterBadge: () => undefined,
      getActiveSession: () => activeSession,
      stopActiveSession: async () => {
        stoppedCount += 1
        const prev = activeSession
        activeSession = null
        return prev
      },
      executeSlashCommand: async (commandText) => {
        if (commandText.includes("interleaved-vigenere")) {
          const fakeTask = makeFakeTask("interleaved-vigenere", "tb4")
          activeSession = {
            trialId: "trial-1",
            conversationId: "sess-tbench",
            task: fakeTask,
            runtime: FAKE_RUNTIME,
            imageTag: "oa-tbench/interleaved-vigenere:580d40454e28",
            imageSource: "cached",
            containerName: "oa-tb-interleaved-vigenere-1",
            containerId: "cid-1234567890ab",
            containerWorkdir: "/app",
            hostMirrorDir: "/tmp/mirror",
            launcherDir: "/tmp/launcher",
            initialFiles: [],
            startedAtMs: Date.now(),
            lastVerification: null
          }
          return {
            kind: "run-turn",
            ok: true,
            subcommand: "run",
            task: fakeTask,
            containerSession: activeSession,
            headerMarkdown: "Started interleaved-vigenere",
            agentPrompt: "Solve interleaved-vigenere now.",
            shouldAutoVerify: true
          }
        }
        return {
          kind: "markdown",
          ok: true,
          subcommand: "status",
          markdown: "No active session"
        }
      },
      verifyActiveSession: async () => ({
        markdown: "### Terminal-Bench Verification: PASS (6/6)",
        verification: mockVerification
      })
    }

    const fakeFetch: typeof fetch = async () =>
      new Response(
        [
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Decrypted interleaved vigenere key and verified output." } }]
          })}`,
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 1000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 750 } }
          })}`,
          "data: [DONE]",
          ""
        ].join("\n\n"),
        {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        }
      )

    const driver = makeChatSessionDriver({
      persistSession: false,
      defaultEndpoint: {
        provider: "openai-compat",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:19999/v1",
        model: "test-model",
        apiKey: "test-key"
      },
      fetchImpl: fakeFetch,
      tbenchWorkbench: workbench,
      createTBenchController: () => fakeController
    })

    const created = await Effect.runPromise(
      driver.createSession({
        sessionID: "sess-tbench",
        cwd: process.cwd(),
        respawnCount: 0,
        engineContext: Context.empty() as never,
        request: { cwd: process.cwd() }
      })
    )

    // 1. Bare `tbench` opens the curated task picker without calling the LLM
    const pickerEvents: string[] = []
    const pickerRes = await Effect.runPromise(
      created.runTurn({
        sessionID: "sess-tbench",
        turnNumber: 1,
        prompt: "tbench",
        signal: new AbortController().signal,
        emitTurnEvent: (ev) =>
          Effect.sync(() => {
            const tag = (ev as { readonly _tag?: string } | null)?._tag
            if (tag) pickerEvents.push(tag)
          }),
        requestApproval: () =>
          Effect.succeed({
            approvalID: "ap-1",
            decision: "allow" as const,
            source: "client" as const,
            settledAt: new Date().toISOString()
          })
      })
    )
    expect(pickerRes.text).toContain("## Terminal-Bench Workbench")
    expect(pickerRes.text).toContain("/tbench interleaved-vigenere")
    expect(pickerRes.text).toContain("[WARM · 215MB]")
    expect(pickerEvents).toContain("SystemOneNotice")

    // 2. `/tbench interleaved-vigenere` starts container, runs LLM turn, and auto-verifies with telemetry
    const runRes = await Effect.runPromise(
      created.runTurn({
        sessionID: "sess-tbench",
        turnNumber: 2,
        prompt: "/tbench interleaved-vigenere",
        signal: new AbortController().signal,
        emitTurnEvent: () => Effect.void,
        requestApproval: () =>
          Effect.succeed({
            approvalID: "ap-2",
            decision: "allow" as const,
            source: "client" as const,
            settledAt: new Date().toISOString()
          })
      })
    )
    expect(runRes.text).toContain("Decrypted interleaved vigenere")
    expect(runRes.text).toContain("Terminal-Bench Verification: PASS (6/6)")
    expect(runRes.text).toContain("Workbench telemetry:")

    const telemetry = workbench.getSessionTelemetry("sess-tbench")
    expect(telemetry?.activeTaskSlug).toBe("interleaved-vigenere")
    expect(telemetry?.containerState).toBe("verified")
    expect(telemetry?.passed).toBe(true)
    expect(telemetry?.criteriaPassed).toBe(6)
    expect(telemetry?.criteriaTotal).toBe(6)

    // 3. Session dispose cleanly stops the container and clears telemetry
    if (created.dispose) {
      await Effect.runPromise(created.dispose())
    }
    expect(stoppedCount).toBe(1)
    expect(workbench.getSessionTelemetry("sess-tbench")).toBeNull()
  })
})

describe("PsionicDaemonServer live HTTP /api/tbench/workbench/* routes", () => {
  it("enforces bearer auth and serves /tasks, /prewarm/status, and /session/:id over loopback HTTP", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-daemon-tbench-wb-")))
    const daemonDir = path.join(root, "daemon")
    const repo = path.join(root, "repo")
    fs.mkdirSync(daemonDir, { recursive: true })
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultCwd: repo,
      adminSkillsDir: null,
      managedSettingsPath: null,
      persistSession: false
    })
    try {
      const state = await daemon.start()
      const authHeaders = { Authorization: `Bearer ${state.token}` }

      const unauth = await fetch(`${state.url}/api/tbench/workbench/tasks`)
      expect(unauth.status).toBe(401)

      const tasksRes = await fetch(`${state.url}/api/tbench/workbench/tasks`, {
        headers: authHeaders
      })
      expect(tasksRes.status).toBe(200)
      const tasksBody = (await tasksRes.json()) as {
        schema: string
        totalCount: number
        starterPresetSlugs: string[]
      }
      expect(tasksBody.schema).toBe(TBENCH_WORKBENCH_CATALOG_SCHEMA)
      expect(tasksBody.totalCount).toBe(15)
      expect(tasksBody.starterPresetSlugs).toHaveLength(6)

      const statusRes = await fetch(`${state.url}/api/tbench/workbench/prewarm/status`, {
        headers: authHeaders
      })
      expect(statusRes.status).toBe(200)
      const statusBody = (await statusRes.json()) as { schema: string; active: boolean }
      expect(statusBody.schema).toBe(TBENCH_WORKBENCH_PREWARM_SCHEMA)
      expect(statusBody.active).toBe(false)

      const sessRes = await fetch(`${state.url}/api/tbench/workbench/session/live-e2e-1`, {
        headers: authHeaders
      })
      expect(sessRes.status).toBe(200)
      const sessBody = (await sessRes.json()) as { schema: string; containerState: string }
      expect(sessBody.schema).toBe(TBENCH_WORKBENCH_TELEMETRY_SCHEMA)
      expect(sessBody.containerState).toBe("idle")
    } finally {
      await daemon.stop()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
