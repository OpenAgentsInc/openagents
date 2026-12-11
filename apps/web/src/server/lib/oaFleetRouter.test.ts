import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { promisify } from "node:util"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { Auth, signNativeAccessToken } from "../Auth.ts"
import { makeInferenceRoutes } from "../routes/inferenceRoutes.ts"
import {
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  deriveTenantCacheSalt,
  fleetNodeAdmitsRequest,
  nextAsiaSupervisorMode,
  OaFleetRouter,
  shouldAsiaSpillover
} from "./oaFleetRouter.ts"
import { createPooledUpstreamClient, resetSharedUpstreamClientForTests } from "./upstreamPool.ts"

const execFileAsync = promisify(execFile)
const SECRET = "test-fleet-router-session-secret-0123456789"

const makeWorkOsBearer = (accountId = "wos_user_FLEET") =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: "Fleet Tester",
      email: "fleet@openagents.com"
    },
    SECRET
  )}`

interface MockNodeController {
  readonly id: string
  readonly port: number
  readonly url: string
  statusCode: number
  activeSlots: number
  maxSlots: number
  queueDepth: number
  wakingFromBackfill: boolean
  asiaServeReady: boolean
  requestsHandled: number
  lastCacheSalt: string
  readonly close: () => Promise<void>
}

const startMockPsionicNode = async (opts: {
  readonly id: string
  readonly port: number
  readonly maxSlots: number
}): Promise<MockNodeController> => {
  const ctrl: MockNodeController = {
    id: opts.id,
    port: opts.port,
    url: `http://127.0.0.1:${opts.port}`,
    statusCode: 200,
    activeSlots: 0,
    maxSlots: opts.maxSlots,
    queueDepth: 0,
    wakingFromBackfill: false,
    asiaServeReady: true,
    requestsHandled: 0,
    lastCacheSalt: "",
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }

  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(ctrl.statusCode === 200 ? 200 : ctrl.statusCode, {
        "content-type": "application/json"
      })
      res.end(
        JSON.stringify({
          status: ctrl.statusCode === 200 ? "ok" : "error",
          backend: ctrl.id,
          active_slots: ctrl.activeSlots,
          max_slots: ctrl.maxSlots,
          queue_depth: ctrl.queueDepth,
          waking_from_backfill: ctrl.wakingFromBackfill,
          supervisor_mode: ctrl.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
        })
      )
      return
    }

    ctrl.requestsHandled += 1
    ctrl.lastCacheSalt = String(req.headers["x-psionic-cache-salt"] ?? "")
    req.on("data", () => {})
    req.on("end", () => {
      if (ctrl.statusCode !== 200) {
        res.writeHead(ctrl.statusCode, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "engine_busy", backend: ctrl.id }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: `cmpl-${ctrl.id}-${ctrl.requestsHandled}`,
          model: "qwen4-35b-a3b",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `served-by:${ctrl.id}` },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: 512,
            completion_tokens: 8,
            prompt_tokens_details: { cached_tokens: 384 }
          }
        })
      )
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(opts.port, "127.0.0.1", () => resolve())
  })

  return ctrl
}

afterEach(() => {
  resetSharedUpstreamClientForTests()
})

describe("Unified oa-fleet-router v0 (IE-13 / M3)", () => {
  it("enforces pure #authority tier isolation, Asia spillover thresholds, and 10m calm drain hysteresis", () => {
    // 1. TEE and >32K prompts NEVER admit onto non-TEE Cloud TPU
    for (const tier of ["tpu_us", "tpu_asia"] as const) {
      expect(
        fleetNodeAdmitsRequest({
          nodeTier: tier,
          healthy: true,
          requireTee: true,
          estimatedCtx: 256,
          priority: "P0_interactive_paid"
        })
      ).toBe(false)
      expect(
        fleetNodeAdmitsRequest({
          nodeTier: tier,
          healthy: true,
          requireTee: false,
          estimatedCtx: 32_769,
          priority: "P0_interactive_paid"
        })
      ).toBe(false)
    }

    // 2. P2/P3 offline training & eval sweeps never enter interactive serving slots
    expect(
      fleetNodeAdmitsRequest({
        nodeTier: "tpu_us",
        healthy: true,
        requireTee: false,
        estimatedCtx: 1_024,
        priority: "P2_surgical_lora_train"
      })
    ).toBe(false)

    // 3. Asia dual-mode supervisor state machine + 600s calm hysteresis
    expect(
      shouldAsiaSpillover({
        usHealthy: true,
        usConsecFailures: 1,
        usWakingFromBackfill: false,
        usLoadPct: 84,
        usQueueDepth: 8,
        queueThreshold: 8,
        usSustainedHighSec: 59
      })
    ).toBe(false)
    expect(
      shouldAsiaSpillover({
        usHealthy: true,
        usConsecFailures: 0,
        usWakingFromBackfill: false,
        usLoadPct: 85,
        usQueueDepth: 0,
        queueThreshold: 8,
        usSustainedHighSec: 0
      })
    ).toBe(true)
    expect(
      nextAsiaSupervisorMode({
        currentMode: "TRAIN_PRIMARY",
        spilloverNeeded: true,
        asiaServeReady: false,
        calmSec: 0,
        usLoadPct: 90,
        usP95TtftMs: 900
      })
    ).toBe("WAKING_SPILLOVER")
    expect(
      nextAsiaSupervisorMode({
        currentMode: "SERVE_SPILLOVER",
        spilloverNeeded: false,
        asiaServeReady: true,
        calmSec: 599,
        usLoadPct: 30,
        usP95TtftMs: 200
      })
    ).toBe("SERVE_SPILLOVER")
    expect(
      nextAsiaSupervisorMode({
        currentMode: "SERVE_SPILLOVER",
        spilloverNeeded: false,
        asiaServeReady: true,
        calmSec: 600,
        usLoadPct: 40,
        usP95TtftMs: 349
      })
    ).toBe("TRAIN_PRIMARY")
  })

  it("proves 0 TEE/long-context leaks to TPU, >=95% (100%) sticky prefix affinity across 50 multi-turn chats, US->Asia spillover, and req#1 wake absorption on ports 18506-18510", async () => {
    const confH100 = await startMockPsionicNode({
      id: "oa-conf-h100-us-1",
      port: 18506,
      maxSlots: 32
    })
    const confG4 = await startMockPsionicNode({
      id: "oa-conf-g4-us-1",
      port: 18507,
      maxSlots: 32
    })
    const tpuUs = await startMockPsionicNode({
      id: "oa-serve-us",
      port: 18508,
      maxSlots: 128
    })
    const tpuAsia = await startMockPsionicNode({
      id: "oa-serve-asia",
      port: 18509,
      maxSlots: 64
    })
    const confCanary = await startMockPsionicNode({
      id: "oa-conf-canary",
      port: 18510,
      maxSlots: 32
    })

    const pooled = createPooledUpstreamClient({ keepAliveMsecs: 30_000 })
    const env = {
      OA_CONFIDENTIAL_QWEN4_URLS: [
        `oa-conf-h100-us-1=${confH100.url}@weight=100@zone=us-central1-a@profile=h100-tdx`,
        `oa-conf-g4-us-1=${confG4.url}@weight=100@zone=us-south1-a@profile=g4-sev`
      ].join(","),
      OA_CONFIDENTIAL_QWEN4_TOKEN: "conf_tok",
      OA_TPU_US_URL: tpuUs.url,
      OA_TPU_ASIA_URL: tpuAsia.url,
      OA_TPU_TOKEN: "tpu_tok"
    }
    const fleetRouter = new OaFleetRouter({ backends: buildFleetBackendsFromEnv(env) })

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "dev_local"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env,
        pooledClient: pooled,
        fleetRouter
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // -----------------------------------------------------------------------
      // A. Zero TEE / >32K Leaks to Non-TEE TPU (even under H100 503 failover!)
      // -----------------------------------------------------------------------
      for (let i = 0; i < 20; i++) {
        const isLongContext = i % 2 === 1
        if (i === 10) confH100.statusCode = 503
        if (i === 14) confH100.statusCode = 200

        const res = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer(`wos_tee_${i}`),
              ...(i % 4 === 2 ? { "x-openagents-zdr": "1" } : {})
            },
            body: JSON.stringify({
              model: isLongContext ? "openagents/psionic-qwen4" : "confidential/psionic-qwen4",
              ...(isLongContext ? { prompt_tokens_hint: 48_000 } : {}),
              messages: [
                { role: "system", content: "Confidential coding workspace." },
                { role: "user", content: `Analyze enclave trace #${i}` }
              ]
            })
          })
        )
        expect(res.status).toBe(200)
        expect(res.headers.get("x-openagents-served-tier")).toBe("tee")
        const backend = res.headers.get("x-oa-backend")
        expect(["oa-conf-h100-us-1", "oa-conf-g4-us-1"]).toContain(backend)
      }
      // Strictly ZERO requests touched US or Asia TPUs!
      expect(tpuUs.requestsHandled).toBe(0)
      expect(tpuAsia.requestsHandled).toBe(0)

      // Poll /health after confH100 recovered to 200 OK so both TEE zones are healthy for Section B:
      await fleetRouter.pollHealthOnce(pooled.fetch)

      // -----------------------------------------------------------------------
      // B. Sticky Prefix-Hash Affinity across 50 4-turn Coding Chats (200 turns)
      // -----------------------------------------------------------------------
      let stickyMatches = 0
      let totalFollowUps = 0
      const firstTurnBackendBySession = new Map<number, string>()

      for (let turn = 1; turn <= 4; turn++) {
        for (let s = 0; s < 50; s++) {
          const messages: Array<Record<string, unknown>> = [
            {
              role: "system",
              content: `You are Agent Q working on repository repo_${s} with invariant set #${s * 17}.`
            },
            {
              role: "user",
              content: `Session ${s}: refactor module_${s}.ts and preserve wire compatibility.`
            }
          ]
          for (let prev = 2; prev <= turn; prev++) {
            messages.push({
              role: "assistant",
              content: `Step ${prev - 1} completed for session ${s}; inspecting diff.`
            })
            messages.push({
              role: "user",
              content: `Continue step ${prev} on session ${s} with additional test coverage.`
            })
          }

          const res = await handler(
            new Request("https://openagents.test/api/v1/inference", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: makeWorkOsBearer(`wos_coder_${s % 5}`)
              },
              body: JSON.stringify({
                model: "confidential/psionic-qwen4",
                messages
              })
            })
          )
          expect(res.status).toBe(200)
          const backend = res.headers.get("x-oa-backend") ?? ""
          if (turn === 1) {
            firstTurnBackendBySession.set(s, backend)
          } else {
            totalFollowUps += 1
            if (backend === firstTurnBackendBySession.get(s)) {
              stickyMatches += 1
            }
          }
        }
      }
      const stickyHitRate = stickyMatches / totalFollowUps
      expect(totalFollowUps).toBe(150)
      expect(stickyHitRate).toBeGreaterThanOrEqual(0.95)
      expect(stickyHitRate).toBe(1.0)
      // Both active-active GPU zones received balanced session share:
      const h100Sessions = [...firstTurnBackendBySession.values()].filter(
        (id) => id === "oa-conf-h100-us-1"
      ).length
      const g4Sessions = [...firstTurnBackendBySession.values()].filter(
        (id) => id === "oa-conf-g4-us-1"
      ).length
      expect(h100Sessions).toBeGreaterThan(10)
      expect(g4Sessions).toBeGreaterThan(10)

      // -----------------------------------------------------------------------
      // C. Standard <= 32K Routing: oa-serve-us -> Asia Spillover -> Wake Absorption
      // -----------------------------------------------------------------------
      const resUs = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_std_1")
          },
          body: JSON.stringify({
            model: "openagents/psionic-qwen4",
            messages: [{ role: "user", content: "Standard US TPU coding turn" }]
          })
        })
      )
      expect(resUs.status).toBe(200)
      expect(resUs.headers.get("x-oa-backend")).toBe("oa-serve-us")
      expect(resUs.headers.get("x-openagents-served-tier")).toBe("private")

      // Saturate oa-serve-us (>= 85% slots: 112 / 128 = 87.5%) and poll /health:
      tpuUs.activeSlots = 112
      await fleetRouter.pollHealthOnce(pooled.fetch)
      expect(fleetRouter.getAsiaSupervisorMode()).toBe("SERVE_SPILLOVER")

      const resSpill = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_std_2")
          },
          body: JSON.stringify({
            model: "openagents/psionic-qwen4",
            messages: [{ role: "user", content: "Overflow turn routed to Asia v6e-8" }]
          })
        })
      )
      expect(resSpill.status).toBe(200)
      expect(resSpill.headers.get("x-oa-backend")).toBe("oa-serve-asia")

      // Simulate reactive pre-first-token 503 failover when oa-serve-us returns 503 directly:
      tpuUs.activeSlots = 10
      await fleetRouter.pollHealthOnce(pooled.fetch)
      tpuUs.statusCode = 503
      const resFailover = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_std_3")
          },
          body: JSON.stringify({
            model: "openagents/psionic-qwen4",
            messages: [{ role: "user", content: "Immediate 503 failover to Asia" }]
          })
        })
      )
      expect(resFailover.status).toBe(200)
      expect(resFailover.headers.get("x-oa-backend")).toBe("oa-serve-asia")

      // Simulate req#1 wake absorption: US waking from overnight TRAIN_BACKFILL & Asia still waking:
      tpuUs.statusCode = 200
      tpuUs.wakingFromBackfill = true
      tpuAsia.asiaServeReady = false
      await fleetRouter.pollHealthOnce(pooled.fetch)

      const resWake = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_std_wake")
          },
          body: JSON.stringify({
            model: "openagents/psionic-qwen4",
            messages: [{ role: "user", content: "First morning turn during TPU mode flip" }]
          })
        })
      )
      expect(resWake.status).toBe(200)
      expect(["oa-conf-h100-us-1", "oa-conf-g4-us-1"]).toContain(resWake.headers.get("x-oa-backend"))
      expect(resWake.headers.get("x-openagents-served-tier")).toBe("tee")

      // Reject P2/P3 batch priorities on interactive endpoints:
      const resP2 = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_batch")
          },
          body: JSON.stringify({
            model: "openagents/psionic-qwen4",
            extra_body: { priority: "P2_surgical_lora_train" },
            messages: [{ role: "user", content: "batch sweep" }]
          })
        })
      )
      expect(resP2.status).toBe(429)

      // -----------------------------------------------------------------------
      // D. 4-Step Canary Weighted Traffic Split (`5%` Canary on port 18510)
      // -----------------------------------------------------------------------
      const canaryRouter = new OaFleetRouter({
        backends: buildFleetBackendsFromEnv({
          OA_CONFIDENTIAL_QWEN4_URLS: [
            `oa-conf-h100-us-1=${confH100.url}@weight=95`,
            `oa-conf-canary=${confCanary.url}@weight=5`
          ].join(","),
          OA_CONFIDENTIAL_QWEN4_TOKEN: "conf_tok"
        })
      })
      let canaryPicks = 0
      const sampleCount = 400
      for (let i = 0; i < sampleCount; i++) {
        const salt = deriveTenantCacheSalt(`acct_${i}`)
        const key = computePrefixAffinityKey({
          tenantSalt: salt,
          body: { messages: [{ role: "user", content: `canary probe ${i}` }] }
        })
        const plan = canaryRouter.selectRoutePlan({
          requireTee: true,
          effectiveMinTier: "tee",
          estimatedPromptTokens: 256,
          affinityKey: key
        })
        expect(plan.ok).toBe(true)
        if (plan.candidates[0]?.backend.id === "oa-conf-canary") {
          canaryPicks += 1
        }
      }
      const canaryShare = canaryPicks / sampleCount
      expect(canaryShare).toBeGreaterThan(0.015)
      expect(canaryShare).toBeLessThan(0.1)
    } finally {
      await dispose()
      pooled.close()
      await Promise.all([
        confH100.close(),
        confG4.close(),
        tpuUs.close(),
        tpuAsia.close(),
        confCanary.close()
      ])
    }
  })

  it("self-heals benched backends after unhealthyCooldownMs and executes live 4-step canary promotion + <60s SLO breach rollback on ports 18503-18504", async () => {
    // 1. Half-open cooldown self-healing check (no background health poller required)
    let fakeClockMs = 1_000_000
    const cdRouter = new OaFleetRouter({
      backends: buildFleetBackendsFromEnv({
        OA_CONFIDENTIAL_QWEN4_URLS:
          "node-a=http://127.0.0.1:18503@weight=100,node-b=http://127.0.0.1:18504@weight=100"
      }),
      unhealthyCooldownMs: 5_000,
      nowMs: () => fakeClockMs
    })
    cdRouter.recordBackendOutcome("node-a", false, 503)
    cdRouter.recordBackendOutcome("node-a", false, 503)
    expect(cdRouter.getBackendState("node-a")?.healthy).toBe(false)
    fakeClockMs += 6_000
    const healedPlan = cdRouter.selectRoutePlan({
      requireTee: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 128,
      affinityKey: "probe-cooldown"
    })
    expect(healedPlan.ok).toBe(true)
    expect(cdRouter.getBackendState("node-a")?.healthy).toBe(true)

    // 2. Live canary-deploy.sh execution against real HTTP endpoints on 18503 & 18504
    let canaryItlP99 = 18.4
    let canaryErr5xxPct = 0.0
    const stableSrv = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ status: "ok", itl_p99_ms: 19.0, ttft_p99_ms: 210.0, error_5xx_pct: 0.0 }))
    })
    const canarySrv = http.createServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain" })
        res.end(
          [
            `psionic_requests_total{status="200",backend="canary"} ${1000 - canaryErr5xxPct * 10}`,
            `psionic_requests_total{status="500",backend="canary"} ${canaryErr5xxPct * 10}`,
            `psionic_itl_p99_ms ${canaryItlP99}`,
            `psionic_ttft_p99_ms 205.0`
          ].join("\n")
        )
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          status: "ok",
          itl_p99_ms: canaryItlP99,
          ttft_p99_ms: 205.0,
          error_5xx_pct: canaryErr5xxPct
        })
      )
    })

    await Promise.all([
      new Promise<void>((resolve) => stableSrv.listen(18503, "127.0.0.1", () => resolve())),
      new Promise<void>((resolve) => canarySrv.listen(18504, "127.0.0.1", () => resolve()))
    ])

    const scriptPath = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      "../../../../../scripts/gcp-confidential-gpu/canary-deploy.sh"
    )
    const stateFile = "/tmp/oa-lane5-build/canary-state-test.json"

    try {
      // A. Healthy canary promotes 5% -> 25% -> 50% -> 100% cleanly:
      const { stdout: okOut } = await execFileAsync("bash", [
        scriptPath,
        "--stable-id",
        "oa-conf-h100-us-1",
        "--stable-url",
        "http://127.0.0.1:18503",
        "--canary-id",
        "oa-conf-h100-us-2",
        "--canary-url",
        "http://127.0.0.1:18504",
        "--step-duration-sec",
        "1",
        "--probe-interval-sec",
        "1",
        "--state-file",
        stateFile
      ])
      expect(okOut).toContain("PROMOTED 100% TO oa-conf-h100-us-2")
      const promotedState = JSON.parse(await fs.readFile(stateFile, "utf8")) as Record<string, unknown>
      expect(promotedState["phase"]).toBe("promoted")
      expect(promotedState["canaryWeight"]).toBe(100)

      // B. Regressed canary (ITL P99 = 88.5 ms > 50 ms & 5xx = 3.0% > 0.5%) halts & rolls back < 60s:
      canaryItlP99 = 88.5
      canaryErr5xxPct = 3.0
      const t0 = Date.now()
      let rollbackExitCode = 0
      try {
        await execFileAsync("bash", [
          scriptPath,
          "--stable-id",
          "oa-conf-h100-us-1",
          "--stable-url",
          "http://127.0.0.1:18503",
          "--canary-id",
          "oa-conf-h100-us-2",
          "--canary-url",
          "http://127.0.0.1:18504",
          "--step-duration-sec",
          "1",
          "--probe-interval-sec",
          "1",
          "--state-file",
          stateFile
        ])
      } catch (err) {
        rollbackExitCode = (err as { code?: number }).code ?? 1
      }
      const rollbackElapsedMs = Date.now() - t0
      expect(rollbackExitCode).toBe(3)
      expect(rollbackElapsedMs).toBeLessThan(60_000)
      const rbState = JSON.parse(await fs.readFile(stateFile, "utf8")) as Record<string, unknown>
      expect(rbState["phase"]).toBe("rolled_back")
      expect(rbState["canaryWeight"]).toBe(0)
      expect(String(rbState["oaConfidentialQwen4Urls"])).toContain("oa-conf-h100-us-1=http://127.0.0.1:18503@weight=100")
      expect(String(rbState["oaConfidentialQwen4Urls"])).not.toContain("oa-conf-h100-us-2")
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => stableSrv.close(() => resolve())),
        new Promise<void>((resolve) => canarySrv.close(() => resolve()))
      ])
    }
  })
})
